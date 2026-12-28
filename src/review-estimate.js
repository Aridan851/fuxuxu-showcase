(function () {
  'use strict';

  // Starting amounts are estimates of a recall pass, not of repeating the
  // first-round task. One topic shared by multiple tasks is counted once.
  const baseMinutes = {概念:5,记忆:5,阅读:5,练习:10,写作:10,模拟:15,其他:5};

  const topicKey = title => title.normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
  // A fixed appointment is always one interval. Only an enabled review with
  // flexible timing may use separate openings. Keep legacy reservations intact.
  function canSplitReview(exam) {
    return exam?.reviewEnabled===true && !(exam.reviewWindow?.start || exam.reviewWindow?.end || exam.reviewWindow?.exactStart) &&
      (exam.reviewSplit ?? !exam.reviewMinutesExplicit);
  }
  function topicTitles(task) {
    if (Array.isArray(task.knowledgePoints)) {
      const points = new Map();
      for (const point of task.knowledgePoints) {
        if (typeof point !== 'string' || !point.trim()) continue;
        const key = topicKey(point);
        if (!points.has(key)) points.set(key,point.trim());
        if (points.size === 8) break;
      }
      if (points.size) return [...points.values()];
    }
    if (typeof task.frequencyTopic === 'string' && task.frequencyTopic.trim()) return [task.frequencyTopic.trim()];
    const title = (task.budgetOriginal?.title || task.title || '').trim();
    // Strip a standalone activity label, retaining substantive subtopics
    // after chapter headings, e.g. “第六章：缺页中断” and “第六章：页面置换”.
    const stripped = title.replace(/\s*(?:[：:·]|\s[-–—]\s)\s*(?:核心概念(?:回顾)?|概念(?:回顾|梳理)|知识梳理|基础练习|典型题(?:练习)?|代表题(?:选练)?|习题练习|错题订正|练习|订正|自测)\s*$/u,'')
      .replace(/\s*[：:·]?\s*(?:专项练习与订正|概念梳理与典型例题)$/u,'');
    return title ? [stripped || title] : [];
  }

  function estimateReview(exam) {
    if (!exam || exam.reviewEnabled === false) return {minutes:0,topics:[]};
    const groups = new Map();
    for (const task of exam.tasks || []) {
      if (task.deferred) continue;
      const titles = topicTitles(task);
      for (const title of titles) {
        const key = topicKey(title);
        const group = groups.get(key) || {title,taskId:task.id,tags:new Set(),base:0,category:'其他',
          highFrequency:false,needsReview:false,timing:null};
        const base = baseMinutes[task.category] || 5;
        if (base > group.base) {group.base = base;group.category = task.category || '其他';}
        group.highFrequency ||= task.highFrequency === true &&
          (titles.length === 1 || (typeof task.frequencyTopic === 'string' && topicKey(task.frequencyTopic) === key));
        group.needsReview ||= task.needsReview === true;
        for (const tag of task.tags || []) if (tag) group.tags.add(tag);
        const t = task.reviewTiming;
        if (Number.isFinite(t?.actual) && Number.isFinite(t.expected) && t.expected > 0 &&
            t.actual >= t.expected * 1.25 && t.actual - t.expected >= 5 &&
            (!group.timing || t.actual/t.expected > group.timing.actual/group.timing.expected)) {
          group.timing = {...t,shared:titles.length > 1};
        }
        groups.set(key,group);
      }
    }
    const covered=new Map((exam.reviewProgress?.topics || []).map(item=>[topicKey(item.title),item.minutes]));
    const topics = [...groups.values()].map(group => {
      const {taskId,title,highFrequency,needsReview} = group;
      const tags = [...group.tags];
      const reasons = [group.category === '其他' ? '基础回顾' : group.category + '回顾'];
      if (needsReview) reasons.push('反馈为没把握');
      if (tags.length) reasons.push('卡点：'+tags.join('、'));
      if (highFrequency) reasons.push('高频考点');
      if (group.timing) reasons.push(`${group.timing.shared ? '综合任务整项' : ''}实际 ${group.timing.actual} 分钟，原估 ${group.timing.expected} 分钟`);
      const suggested = Math.min(30,group.base + (needsReview ? 5 : 0) + (tags.length ? 5 : 0) +
        (highFrequency ? 5 : 0) + (group.timing ? 5 : 0));
      const minutes=suggested-(covered.get(topicKey(title)) || 0);
      return {taskId,title,minutes,reason:reasons.join('；'),tags,needsReview,highFrequency};
    }).filter(topic=>topic.minutes>0);
    topics.sort((a,b) => Number(b.needsReview)-Number(a.needsReview) ||
      Number(Boolean(b.tags.length))-Number(Boolean(a.tags.length)) || Number(b.highFrequency)-Number(a.highFrequency) ||
      b.minutes-a.minutes);
    return {minutes:topics.reduce((sum,topic) => sum+topic.minutes,0),topics};
  }

  // Once a budget is chosen, cover the highest-priority points first.
  // A partial last topic keeps its remaining minutes visible in the draft.
  function fitReviewTopics(estimate, budget) {
    const topics = [], remaining = [];
    let left = Math.max(0,Math.floor(budget));
    for (const topic of estimate.topics) {
      const minutes = Math.min(left,topic.minutes);
      if (minutes) topics.push({...topic,minutes});
      if (minutes < topic.minutes) remaining.push({...topic,minutes:topic.minutes-minutes});
      left -= minutes;
    }
    // A longer manual reservation can give the covered points a deeper pass.
    if (left > 0 && topics.length) topics.forEach((topic,index) => {
      topic.minutes += Math.floor(left/topics.length) + Number(index < left%topics.length);
    });
    return {topics,remaining};
  }

  // Spend the budget once, then walk the resulting sequence in chronological
  // order. A point crossing a card boundary carries only its remaining minutes.
  function divideReviewTopics(topics,minutesPerCard) {
    let index=0,offset=0;
    return minutesPerCard.map(budget=>{
      const assigned=[];
      while (budget>0 && index<topics.length) {
        const topic=topics[index];
        const minutes=Math.min(budget,topic.minutes-offset);
        if (minutes>0) assigned.push({...topic,minutes,...(offset ? {continued:true} : {})});
        budget-=minutes;
        offset+=minutes;
        if (offset>=topic.minutes) {index++;offset=0;}
      }
      return assigned;
    });
  }

  function addReviewProgress(previous,entry) {
    const points=new Map();
    for (const part of [...(previous?.topics || []),...(entry.topics || [])]) {
      if (!part.title || !(part.minutes>0)) continue;
      const key=topicKey(part.title);
      const prior=points.get(key);
      points.set(key,{title:part.title,minutes:(prior?.minutes || 0)+part.minutes});
    }
    return {minutes:(previous?.minutes || 0)+entry.minutes,topics:[...points.values()]};
  }

  // Manual budgets can give a topic more than its base estimate. Reconstruct
  // the credited share before splitting the remaining work across new cards.
  function remainingTopics(exam,budget) {
    const progress=exam.reviewProgress;
    if (progress?.minutes) {
      const covered=new Map(progress.topics.map(item=>[topicKey(item.title),item.minutes]));
      const full=estimateReview({...exam,reviewProgress:null});
      const queue=fitReviewTopics(full,budget+progress.minutes).topics.map(topic=>({
        ...topic,minutes:topic.minutes-(covered.get(topicKey(topic.title)) || 0)
      })).filter(topic=>topic.minutes>0);
      if (queue.reduce((sum,item)=>sum+item.minutes,0)===budget) return queue;
    }
    return fitReviewTopics(estimateReview(exam),budget).topics;
  }

  // Callers supply the ordinary scheduler with their existing hard constraints.
  // Keep the greatest verified duration, including when free time is fragmented.
  function fitReviewDuration(maximum, tryMinutes) {
    let low = 0, high = Number.isFinite(maximum) ? Math.max(0,Math.floor(maximum)) : 0, result = null;
    if (high) {
      const full = tryMinutes(high);
      if (full) return {minutes:high,result:full};
      high--;
    }
    while (low < high) {
      const middle = Math.ceil((low+high)/2);
      const trial = tryMinutes(middle);
      if (trial) {low = middle;result = trial;} else high = middle-1;
    }
    return {minutes:low,result};
  }

  const api = {estimateReview,fitReviewTopics,fitReviewDuration,canSplitReview,divideReviewTopics,addReviewProgress,remainingTopics};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.StudyReviewEstimate = api;
})();
