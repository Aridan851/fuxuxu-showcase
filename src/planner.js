(function () {
  'use strict';

  const {minute, localTime, parseTime, wholeMinutes, availableSections, calendar} =
    typeof module !== 'undefined' && module.exports ? require('./scheduler.js') : globalThis.StudyScheduler;
  const {remainingTopics,canSplitReview,divideReviewTopics} = typeof module !== 'undefined' && module.exports ?
    require('./review-estimate.js') : globalThis.StudyReviewEstimate;
  const defaultReviewMinutes = 25;
  const reserveTitle = '二轮回看 · 预留';
  const tagOrder = ['易错', '概念不清', '步骤易漏', '需背记', '耗时偏长'];

  function taskKey(examId, taskId) {
    return JSON.stringify([examId, taskId]);
  }

  // Only examStart denotes an actual confirmed start. Old deadlines and
  // conservative afternoon cutoffs must never invent an arrival appointment.
  function examArrivalBlock(exam) {
    const end = parseTime(exam?.examStart);
    if (!Number.isFinite(end)) return null;
    return {start: localTime(end - 60 * minute), end: exam.examStart};
  }

  function studyDeadline(exam) {
    const arrival = examArrivalBlock(exam);
    if (!arrival && exam.examDate && exam.deadlineBasis!=='before-afternoon' && exam.deadlineBasis!=='explicit' &&
      Number.isFinite(parseTime(exam.examDate+'T00:00')) && exam.deadline>exam.examDate+'T00:00') {
      return exam.examDate+'T00:00';
    }
    return arrival && arrival.start < exam.deadline ? arrival.start : exam.deadline;
  }

  function examScheduleConflict(exam, entries, now) {
    const current = parseTime(now);
    const deadline = studyDeadline(exam);
    const cutoff = parseTime(deadline);
    const arrival = examArrivalBlock(exam);
    const arrivalStart = parseTime(arrival?.start);
    const arrivalEnd = parseTime(arrival?.end);
    for (const entry of entries) {
      const end = parseTime(entry.end);
      if (end <= current) continue;
      if (entry.examId === exam.id && end > cutoff) return {kind:'deadline', entry, limit:deadline};
      if (end > arrivalStart && parseTime(entry.start) < arrivalEnd) return {kind:'arrival', entry, limit:arrival.start};
    }
    return null;
  }

  function reviewTopics(tasks, availableMinutes) {
    const candidates = tasks.filter(task => task.status === 'done' &&
      (task.highFrequency === true || task.needsReview === true)).map(task => ({
      taskId: task.id,
      title: task.title,
      tags: [...new Set(task.tags || [])].filter(tag => tagOrder.includes(tag)),
      highFrequency: task.highFrequency === true,
      needsReview: task.needsReview === true,
      priority: task.priority,
    }));
    const rank = topic => topic.tags.reduce((best, tag) => Math.min(best, tagOrder.indexOf(tag)), tagOrder.length);
    candidates.sort((a, b) => rank(a) - rank(b) || Number(a.priority === 'optional') - Number(b.priority === 'optional'));
    const topics = candidates.slice(0, Math.max(1, Math.floor(availableMinutes / 8)));
    return topics.map(({taskId, title, tags, highFrequency, needsReview}, index) => ({
      taskId, title, tags, highFrequency, needsReview,
      minutes: Math.floor(availableMinutes / topics.length) + Number(index < availableMinutes % topics.length),
    }));
  }

  function dropDisabledReviews(entries,examsById) {
    const skip = entry => entry && (entry.kind === 'review' || entry.kind === 'reserve') &&
      examsById.get(entry.examId)?.reviewEnabled === false;
    return entries.filter((entry,index) => !skip(entry) &&
      !(entry.kind === 'buffer' && ((skip(entries[index-1]) && entries[index-1].end === entry.start) ||
        (skip(entries[index+1]) && entries[index+1].start === entry.end))));
  }

  function clearDisabledReviews(plan,input) {
    if (!input.exams?.some(exam=>exam.reviewEnabled === false)) return plan;
    const examsById = new Map(input.exams.map(exam => [exam.id,exam]));
    const entries = dropDisabledReviews(plan.entries,examsById);
    const unscheduled = dropDisabledReviews(plan.unscheduled || [],examsById);
    if (unscheduled.length === (plan.unscheduled || []).length) return {...plan,entries};
    const removedReasons = new Set(plan.unscheduled.filter(gap=>!unscheduled.includes(gap)).map(gap=>gap.reason));
    const issues = (plan.issues || []).filter(issue=>!removedReasons.has(issue) || unscheduled.some(gap=>gap.reason===issue));
    return {...plan,entries,unscheduled,issues,feasible:!issues.length && !unscheduled.some(isRequiredGap)};
  }

  function refreshReviewEntries(plan, input) {
    const examsById = new Map((input.exams || []).map(exam => [exam.id, exam]));
    plan = clearDisabledReviews(plan,input);
    const plannedTasks = new Set(plan.entries.filter(entry => entry.kind === 'study' || entry.kind === 'correction')
      .map(entry => taskKey(entry.examId, entry.taskId)));
    const entries = plan.entries.slice();
    const grouped=new Map();
    for (const [index,entry] of entries.entries()) {
      if (entry.kind!=='reserve' && entry.kind!=='review') continue;
      if (!grouped.has(entry.examId)) grouped.set(entry.examId,[]);
      grouped.get(entry.examId).push(index);
    }
    for (const [examId,indices] of grouped) {
      indices.sort((a,b)=>entries[a].start.localeCompare(entries[b].start));
      const exam = examsById.get(examId);
      const tasks = exam?.tasks || [];
      const ready = exam && !exam.reviewDone && tasks.every(task => task.status === 'done' || task.deferred ||
        (task.priority === 'optional' && !plannedTasks.has(taskKey(exam.id, task.id))));
      const lengths=indices.map(i=>entries[i].minutes);
      const total=lengths.reduce((n,m)=>n+m,0);
      const topics = !ready ? [] : exam.reviewEnabled === true ?
        remainingTopics({...exam,tasks:tasks.filter(task=>task.status==='done')},total) : reviewTopics(tasks,total);
      const parts=divideReviewTopics(topics,lengths);
      for (const [part,i] of indices.entries()) {
        const entry={...entries[i]};
        delete entry.reviewPart;
        delete entry.reviewParts;
        delete entry.topics;
        if (indices.length>1) Object.assign(entry,{reviewPart:part+1,reviewParts:indices.length});
        if (parts[part].length) {
          entry.kind='review';
          entry.title=exam.reviewEnabled===true ? '二轮回看 · 知识点复习' : '二轮回看 · 高频与薄弱点';
          entry.topics=parts[part];
        } else {
          entry.kind='reserve';
          entry.title=reserveTitle;
        }
        entries[i]=entry;
      }
    }
    return {...plan,entries};
  }

  const isRequiredGap = item => item.priority === 'required' && !item.expired;

  function firstRoundConflictDetails(unscheduled) {
    const gaps = unscheduled.filter(item => isRequiredGap(item) && item.kind !== 'reserve');
    return {listed: gaps.slice(0, 4), omitted: gaps.slice(4),
      minutes: gaps.reduce((total, item) => total + item.minutes, 0)};
  }

  function planIssues(unscheduled, exams) {
    const issues = unscheduled.filter(isRequiredGap).map(item => item.reason);
    for (const exam of exams) {
      if (!Number.isFinite(parseTime(exam.deadline))) issues.push(`请确认${exam.title}的考试时间`);
    }
    return [...new Set(issues)];
  }

  function explainPlanConflict(input, plan, selection, nextStep) {
    const gaps = (plan.unscheduled || []).filter(isRequiredGap);
    if (!gaps.length) {
      const issues = [...new Set(plan.issues || [])].filter(Boolean);
      return ['这次没有生成可用的复习计划。', ...issues.slice(0, 3), nextStep ||
        issues.length ? '' : '请确认考试时间和可用的复习时段，我再试排。'].filter(Boolean).join('\n');
    }

    const lines = ['按目前的安排，这次还排不出完整的复习计划。'];
    for (const exam of input.exams) {
      const courseGaps = gaps.filter(item => item.examId === exam.id);
      if (!courseGaps.length) continue;
      const {listed, omitted, minutes: studyMinutes} = firstRoundConflictDetails(courseGaps);
      const reserve = courseGaps.find(item => item.kind === 'reserve');
      const totals = [];
      if (studyMinutes) totals.push(`一轮还有 ${studyMinutes} 分钟没排上`);
      if (reserve) totals.push(canSplitReview(exam) ? '二轮分段后还缺 '+reserve.minutes+' 分钟' :
        '还需要一段连续 '+reserve.minutes+' 分钟的二轮时间');
      const deadline = studyDeadline(exam);
      const examTime = examArrivalBlock(exam) ? `，开考 ${exam.examStart.replace('T', ' ')}` : '';
      lines.push('', `${exam.title}${deadline ? `（复习截止 ${deadline.replace('T', ' ')}${examTime}）` : ''}：${totals.join('，')}。`);
      if (listed.length > 1 || omitted.length) lines.push('一轮缺口明细（已计入上面的一轮合计）：');
      for (const item of listed) {
        const title = exam.tasks?.find(task => task.id === item.taskId)?.title || '复习任务';
        const stage = item.kind === 'correction' ? '（订正）' : '';
        const constraint = item.constrained ? '在指定时段内' : '';
        if (listed.length === 1 && !omitted.length) {
          lines.push(`一轮缺口全部来自「${title}」${stage}。${constraint ? '这项任务需要排在指定时段内。' : ''}`);
        } else lines.push(`• ${title}${stage}：${constraint}还差 ${item.minutes} 分钟`);
      }
      if (omitted.length) lines.push(`• 另有 ${omitted.length} 项一轮任务未排完`);
    }
    lines.push('', nextStep || (selection
      ? '你可以给这项任务换一个时段，或放宽它的时间范围，我会重新试排。'
      : '你可以告诉我哪天能多留一段时间，或让我保留现有时段和二轮，把一轮缩到最重要的内容。你想怎么调整？'));
    return lines.join('\n');
  }

  function keepCourses(plan, exams) {
    const ids = new Set(exams.map(exam => exam.id));
    const entries = plan.entries.filter(entry => ids.has(entry.examId));
    const unscheduled = plan.unscheduled.filter(item => ids.has(item.examId));
    const issues = planIssues(unscheduled, exams);
    return {
      entries: entries.filter((entry, index) => {
        if (entry.kind !== 'buffer') return true;
        const previous = entries[index - 1];
        const next = entries[index + 1];
        return previous?.date === entry.date && previous.end === entry.start &&
          next?.date === entry.date && next.kind !== 'buffer';
      }),
      unscheduled, issues, feasible: issues.length === 0,
    };
  }

  function firstRoundBooked(exam,entries) {
    return exam.tasks.every(task => task.priority==='optional' || task.status==='done' || task.deferred ||
      entries.filter(row=>row.examId===exam.id && row.taskId===task.id && ['study','correction'].includes(row.kind))
        .reduce((sum,row)=>sum+wholeMinutes(row.minutes),0) >=
          (task.status==='correction' ? 0 : wholeMinutes(task.practice))+wholeMinutes(task.correction));
  }

  function makePlan(input, {now = input.now || localTime(Date.now()), previous = [], focusExamIds = [],
    confirmedEntries = previous, priorityExamIds = input.priorityExamIds || [], lockConfirmedBookings = false,
    reviewOnly = false, reviewUnavailable = [], trialUnavailable = [], targets = []} = {}) {
    const firstTask = targets.find(t=>t.target==='first');
    const start = parseTime(now);
    if (!Number.isFinite(start)) return {entries: [], unscheduled: [], feasible: false, issues: ['请确认当前日期和时间']};
    const horizon = new Date(start).setDate(new Date(start).getDate() + 366);
    // A mixed plan can retain global daily mode while one course has explicit
    // timed windows. The dedicated actual-start stamp still owns this rule.
    const arrivalBlocks = (input.exams || []).map(examArrivalBlock).filter(Boolean);
    const sharedBusy = [...(input.busy || []), ...arrivalBlocks];
    const exams = (input.exams || []).map(exam => {
      const deadline = studyDeadline(exam);
      return {...exam, deadline, tasks: exam.tasks || [], deadlineTime: Math.min(parseTime(deadline), horizon)};
    });
    if (!exams.length) return {entries: [], unscheduled: [], feasible: false, issues: ['请先提供至少一门考试和考试时间']};
    const latest = Math.max(start, ...exams.map(exam => exam.deadlineTime).filter(Number.isFinite));
    const focus = new Set(focusExamIds);
    if (reviewOnly) {
      const exam=exams.find(item=>focus.has(item.id));
      if (!lockConfirmedBookings || focus.size!==1 || !exam || !canSplitReview(exam) ||
          exam.reviewDone || exam.reviewDeferred || !(exam.reviewMinutes>0) || !(exam.deadlineTime>start) ||
          !firstRoundBooked(exam,confirmedEntries.filter(row=>input.mode==='timed' || exam.windows?.length ?
            row.start>=now : row.date>=now.slice(0,10)))) {
        return {entries:[],unscheduled:[],feasible:false,issues:['补排二轮前，请先确认一门可分段的考试，并保留已排的一轮和订正。']};
      }
    }
    if (!Array.isArray(priorityExamIds) || priorityExamIds.some(id => !exams.some(exam => exam.id === id))) {
      return {entries: [], unscheduled: [], feasible: false, issues: ['优先安排的课程需要属于当前计划。']};
    }
    if (focus.size && priorityExamIds.some(id => !focus.has(id))) {
      return {entries: [], unscheduled: [], feasible: false, issues: ['只能优先安排本轮要重排的课程。']};
    }
    const heldIds = new Set(exams.filter(exam => focus.size && !focus.has(exam.id)).map(exam => exam.id));
    const locked = dropDisabledReviews(confirmedEntries,new Map(exams.map(exam=>[exam.id,exam])))
      .filter(entry => heldIds.has(entry.examId) || reviewOnly && !['reserve','review'].includes(entry.kind));
    const fixed = locked.filter(entry => parseTime(entry.end) > start);
    const blocked = fixed.filter(entry => sharedBusy.some(range => range.start < entry.end && range.end > entry.start));
    const fixedBusy = lockConfirmedBookings ? fixed.filter(entry => entry.kind === 'buffer') : fixed;
    const fixedBookings = lockConfirmedBookings ? fixed.filter(entry => entry.kind !== 'buffer') : [];
    const fixedRanges = fixedBusy.map(({start, end}) => ({start, end}));
    const working = {...input, busy: [...sharedBusy, ...fixedRanges],
      spent: [...(input.spent || []), ...fixedBusy.map(entry => ({date: entry.date, minutes: lockConfirmedBookings ?
        (parseTime(entry.end) - Math.max(start, parseTime(entry.start))) / minute : entry.minutes}))]};
    // A daily card's hidden start can be in the past even when the learner
    // still has all its work to do today. Keep its full share of today's cap.
    if (reviewOnly) {
      for (const row of locked.filter(row=>row.date===now.slice(0,10) && row.start<now)) {
        const minutes=(Math.min(start,parseTime(row.end))-parseTime(row.start))/minute;
        working.spent.push({date:row.date,minutes});
        if (working.sessionBudget?.examIds?.includes(row.examId)) {
          working.sessionBudget={...working.sessionBudget,minutes:Math.max(0,working.sessionBudget.minutes-minutes)};
        }
      }
    }
    const sections = availableSections(working, start, latest);
    const courseWindows = new Map(exams.map(exam => {
      const included = exam.windows || [];
      const excluded = exams.filter(other => other.id !== exam.id && other.exclusiveWindows === true)
        .flatMap(other => other.windows || []);
      // Only new allocations must avoid unrelated plans. A previously
      // accepted overlap on a pinned course cannot block another course.
      if (!heldIds.has(exam.id) && (input.mode==='timed' || included.length)) excluded.push(...trialUnavailable);
      if (reviewOnly && focus.has(exam.id)) excluded.push(...reviewUnavailable);
      if (exam.studyPeriod?.from && exam.studyPeriod.from+'T00:00'>now) excluded.push({start:now,end:exam.studyPeriod.from+'T00:00'});
      if (!included.length && !excluded.length) return [exam.id, undefined];
      return [exam.id, availableSections({mode: included.length ? 'timed' : 'daily',
        windows: included, busy: excluded}, start, latest)];
    }));
    const previousByTask = new Map();
    for (const entry of previous) {
      if (entry.kind === 'buffer') continue;
      const key = taskKey(entry.examId, entry.taskId);
      if (!previousByTask.has(key)) previousByTask.set(key, []);
      const from = parseTime(entry.start);
      const to = parseTime(entry.end);
      if (from >= start && to > from) previousByTask.get(key).push({start: from, minutes: (to - from) / minute});
    }
    const activeExams = exams.filter(exam => !heldIds.has(exam.id));
    const prioritized = [...new Set(priorityExamIds)].filter(id => activeExams.some(exam => exam.id === id));
    const priorityGroups = prioritized.map(id => new Set([id]));
    priorityGroups.push(new Set(activeExams.filter(exam => !prioritized.includes(exam.id)).map(exam => exam.id)));
    const reviewOrder = activeExams.filter(exam => exam.reviewEnabled !== false && !exam.reviewDone && !exam.reviewDeferred &&
      (exam.reviewEnabled !== true || exam.reviewMinutes !== 0) && exam.deadlineTime > start)
      .sort((a, b) => b.deadlineTime - a.deadlineTime);
    const reviewConstraints = new Map(reviewOrder.map(exam => {
      const window = exam.reviewWindow;
      const from = parseTime(window?.start);
      const to = parseTime(window?.end);
      const exact = window?.exactStart === true;
      const constrained = Boolean(window && (window.start || window.end || exact));
      const invalid = constrained && ((window.start && !Number.isFinite(from)) ||
        (window.end && !Number.isFinite(to)) || (exact && !Number.isFinite(from)) ||
        (Number.isFinite(from) && Number.isFinite(to) && to <= from));
      return [exam.id, {constrained, invalid,
        earliest: Number.isFinite(from) ? from : -Infinity,
        latest: Number.isFinite(to) ? to : Infinity,
        exactStart: exact ? from : undefined}];
    }));
    const units = (reviewOnly ? [] : activeExams).flatMap(exam => exam.tasks.filter(task => task.status !== 'done' && !task.deferred).map(task => {
      const practice = task.status === 'correction' ? 0 : wholeMinutes(task.practice);
      const correction = wholeMinutes(task.correction);
      const startTime = parseTime(task.scheduleWindow?.start);
      const endTime = parseTime(task.scheduleWindow?.end);
      const exact = task.scheduleWindow?.exactStart === true;
      const constrained = exact ? startTime >= start : endTime > start || (!Number.isFinite(endTime) && startTime >= start);
      const ordered=firstTask?.examId===exam.id && task.status==='todo' && !task.scheduleWindow;
      const first=ordered && firstTask.taskIds.includes(task.id);
      return {key: taskKey(exam.id, task.id), examId: exam.id, taskId: task.id, title: task.title,
        length: practice + correction, practice, kind: practice ? 'study' : 'correction',
        first,ordered,optional: task.priority === 'optional' && !constrained && !first, splittable: Boolean(task.splittable), exam,
        constrained, windows: courseWindows.get(exam.id),
        earliest: constrained && Number.isFinite(startTime) ? startTime : -Infinity,
        latest: constrained && Number.isFinite(endTime) ? endTime : Infinity,
        exactStart: constrained && exact ? startTime : undefined};
    })).filter(unit => unit.length);

    function candidate(reserveOrder, preserve, prioritizeLong, reserveCutoffs = new Map(), splitReviews = false) {
      const schedule = calendar(working, sections, {bufferFields: booking => ({
        examId: lockConfirmedBookings && heldIds.has(booking.examId) ? focusExamIds[0] : booking.examId
      })});
      const lockedConflict = fixedBookings.find(entry => {
        const from = Math.max(start, parseTime(entry.start));
        const end = parseTime(entry.end);
        const minutes = (end - from) / minute;
        return !schedule.place({...entry, key:taskKey(entry.examId, entry.taskId), fixed:true}, minutes,
          {deadline:end, preferred:{start:from, minutes}});
      });
      const reserveStarts = new Map();
      const unscheduled = [];
      let kept = 0;
      let firstStart=Infinity;

      function allocate(item, length, deadline, backwards = false) {
        let remaining = length;
        // A shorter task must not backfill a gap preceding the requested
        // chapter, even if it would fit there by itself.
        const earliest = item.ordered && !item.first && Number.isFinite(firstStart) ?
          Math.max(firstStart,item.earliest) : item.earliest;
        if (preserve && !item.first) {
          for (const preferred of previousByTask.get(item.key) || []) {
            const placed = schedule.place(item, remaining, {deadline, earliest, preferred})?.minutes || 0;
            remaining -= placed;
            kept += placed;
          }
        }
        while (remaining) {
          const placed = schedule.place(item, remaining, {deadline, earliest, backwards});
          if (!placed) break;
          if (item.first) firstStart=Math.min(firstStart,placed.end-placed.minutes*minute);
          remaining -= placed.minutes;
        }
        return remaining;
      }

      const exactPlacements = new Map();
      for (const unit of units.filter(unit => unit.exactStart !== undefined)) {
        const placed = schedule.place(unit, unit.length, {
          deadline: Math.min(unit.exam.deadlineTime, unit.latest),
          preferred: {start: unit.exactStart, minutes: unit.length}
        });
        if (placed) exactPlacements.set(unit.key, placed);
      }

      const deadline = unit => Math.min(reserveStarts.get(unit.examId) ?? unit.exam.deadlineTime, unit.latest);
      const byDeadline = (a, b) => (deadline(a) || Infinity) - (deadline(b) || Infinity);
      const byLength = (a, b) => Number(a.splittable) - Number(b.splittable) || b.length - a.length;
      const byWindow = (a, b) => Number(b.constrained) - Number(a.constrained);

      function allocateReview(exam) {
        const constraint = reviewConstraints.get(exam.id);
        const taskId = `review:${exam.id}`;
        const length = wholeMinutes(exam.reviewMinutes) || defaultReviewMinutes;
        const review = {key: taskKey(exam.id, taskId), examId: exam.id, taskId, kind: 'reserve', title: reserveTitle,
          splittable:splitReviews && canSplitReview(exam),
          windows: courseWindows.get(exam.id)};
        const cutoff = Math.min(reserveCutoffs.get(exam.id) ?? exam.deadlineTime, constraint.latest);
        const settled=reviewOnly ? fixed.filter(entry=>entry.examId===exam.id && entry.kind!=='buffer').map(entry=>parseTime(entry.end)) : [];
        const earliest = Math.max(constraint.earliest,...settled, ...units.filter(unit => unit.examId === exam.id && exactPlacements.has(unit.key))
          .map(unit => exactPlacements.get(unit.key).end));
        const remaining = constraint.invalid ? length : constraint.exactStart !== undefined
          ? (schedule.place(review, length, {deadline: cutoff, earliest,
            preferred: {start: constraint.exactStart, minutes: length}}) ? 0 : length)
          : allocate({...review, earliest}, length, cutoff, true);
        if (remaining) {
          unscheduled.push({examId: exam.id, taskId, minutes: remaining, kind: 'reserve', priority: 'required',
            ...(constraint.constrained ? {constrained: true} : {}),
            reason: canSplitReview(exam) ? exam.title+'的二轮回看分段后仍缺 '+remaining+' 分钟' :
              constraint.constrained ? `${exam.title}的二轮回看无法完整安排到指定时段（需要连续 ${length} 分钟）` :
              `${exam.title}考前缺少 ${length} 分钟的连续二轮时段`});
        }
      }

      // Exact review times are hard appointments, just like exact first-round tasks.
      // Book them before flexible reviews so a previous slot cannot displace them.
      for (const exam of reserveOrder.filter(exam => reviewConstraints.get(exam.id).exactStart !== undefined)) {
        allocateReview(exam);
      }
      // Allocate required work and reviews by course priority, then use remaining time for optional work.
      const phases = [false, true].flatMap(optional => priorityGroups.map(group => ({group, optional})));
      for (const {group, optional} of phases) {
        for (const exam of reserveOrder.filter(exam => !optional && group.has(exam.id) &&
            reviewConstraints.get(exam.id).exactStart === undefined)) {
          allocateReview(exam);
        }
        for (const booking of schedule.bookings()) {
          if (booking.kind === 'reserve') reserveStarts.set(booking.examId,
            Math.min(reserveStarts.get(booking.examId) ?? Infinity,booking.start));
        }

        const order = units.filter(unit => group.has(unit.examId) && unit.optional === optional).sort((a, b) =>
          Number(b.first)-Number(a.first) || (prioritizeLong ? byWindow(a, b) || byLength(a, b) || byDeadline(a, b) :
            byDeadline(a, b) || byWindow(a, b) || byLength(a, b)));
        for (const unit of order) {
          const remaining = unit.exactStart === undefined ? allocate(unit, unit.length, deadline(unit)) :
            (exactPlacements.has(unit.key) ? 0 : unit.length);
          if (!remaining) continue;
          const stage = unit.kind === 'correction' ? '订正' : '一轮复习';
          let reason = `${unit.exam.title}二轮回看前缺少 ${remaining} 分钟的${stage}时间`;
          if (!Number.isFinite(unit.exam.deadlineTime)) reason = `请确认${unit.exam.title}的考试时间`;
          else if (unit.exam.deadlineTime <= start) reason = `${unit.exam.title}的考试时间已到`;
          else if (!reserveStarts.has(unit.examId)) reason = `${unit.exam.title}考前缺少 ${remaining} 分钟的${stage}时间`;
          if (unit.constrained) {
            reason = `「${unit.title}」在指定时段缺少 ${remaining} 分钟，请换一个复习时段`;
          }
          unscheduled.push({examId: unit.examId, taskId: unit.taskId, minutes: remaining,
            kind: unit.kind, priority: unit.optional ? 'optional' : 'required', reason,
            ...(unit.constrained ? {constrained: true} : {}),
            expired: unit.exam.deadlineTime <= start});
        }
      }

      return {bookings: schedule.bookings(), unscheduled, kept, reserveCutoffs, lockedConflict};
    }

    function score(plan) {
      const required = plan.unscheduled.filter(isRequiredGap);
      const optional = plan.unscheduled.filter(item => item.priority === 'optional' && !item.expired);
      const total = items => items.reduce((sum, item) => sum + item.minutes, 0);
      const priorityGaps = prioritized.map(id => total(required.filter(item => item.examId === id)));
      const segments=plan.bookings.filter(b=>b.kind==='reserve' && !b.fixed).length;
      return [...priorityGaps, total(required), required.length, total(optional), optional.length, -plan.kept,segments];
    }

    let best;
    let bestScore;
    function consider(plan) {
      const nextScore = score(plan);
      const different = bestScore?.findIndex((value, index) => value !== nextScore[index]);
      if (!best || (different >= 0 && nextScore[different] < bestScore[different])) {
        best = plan;
        bestScore = nextScore;
      }
    }

    for (const reserveOrder of [reviewOrder, [...reviewOrder].reverse()]) {
      for (const preserve of previousByTask.size ? [true, false] : [false]) {
        for (const prioritizeLong of [false, true]) {
          consider(candidate(reserveOrder, preserve, prioritizeLong));
        }
      }
    }

    // Keep a usable uninterrupted slot when available. Also try splitting if
    // that would admit more work or preserve an already accepted split.
    const flexible=reviewOrder.filter(canSplitReview);
    if (flexible.length && (best.unscheduled.length || flexible.some(exam=>
      previousByTask.get(taskKey(exam.id,'review:'+exam.id))?.length>1))) {
      for (const order of [reviewOrder,[...reviewOrder].reverse()]) {
        for (const preserve of previousByTask.size ? [true,false] : [false]) {
          for (const long of [false,true]) consider(candidate(order,preserve,long,undefined,true));
        }
      }
    }

    // Spread reviews earlier when packing them close to exams blocks a longer first-round task.
    for (let attempt = 0; attempt < 2 && best.unscheduled.some(isRequiredGap) && reviewOrder.length > 1; attempt++) {
      const initial = best;
      // One cutoff per exam. A long review may occupy many short windows.
      const visited=new Set();
      const reserves = initial.bookings.filter(booking => {
        if (booking.kind!=='reserve' || booking.fixed || visited.has(booking.examId)) return false;
        visited.add(booking.examId);
        return true;
      });
      for (const reserve of reserves) {
        if (reviewConstraints.get(reserve.examId)?.constrained) continue;
        const earlier = sections.filter(section => section.end <= reserve.start).slice(-8).reverse();
        const cutoffs = new Set([reserve.start, ...earlier.map(section => section.end)]);
        for (const cutoff of cutoffs) {
          const reserveCutoffs = new Map(initial.reserveCutoffs).set(reserve.examId, cutoff);
          consider(candidate(reviewOrder, false, false, reserveCutoffs,flexible.length>0));
          consider(candidate(reviewOrder, false, true, reserveCutoffs,flexible.length>0));
          if (!best.unscheduled.some(isRequiredGap)) break;
        }
        if (!best.unscheduled.some(isRequiredGap)) break;
      }
      if (best === initial) break;
    }

    const remainingPractice = new Map(units.map(unit => [unit.key, unit.practice]));
    const entries = best.bookings.filter(booking => !booking.fixed).map(booking => {
      const {examId, taskId, date, start: from, end: to, minutes} = booking;
      const entry = {examId, taskId, date, start: localTime(from), end: localTime(to), minutes,
        kind: booking.kind, title: booking.title};
      if (booking.kind === 'study' || booking.kind === 'correction') {
        entry.practiceMinutes = Math.min(minutes, remainingPractice.get(booking.key));
        entry.correctionMinutes = minutes - entry.practiceMinutes;
        remainingPractice.set(booking.key, remainingPractice.get(booking.key) - entry.practiceMinutes);
        if (!entry.practiceMinutes) entry.kind = 'correction';
      }
      return entry;
    });
    const issues = planIssues(best.unscheduled, activeExams);
    if (blocked.length || best.lockedConflict) {
      const entry = blocked[0] || best.lockedConflict;
      const course = exams.find(exam => exam.id === entry.examId)?.title;
      issues.push(blocked.length ?
        `新增占用与${course}的已确认安排重叠（${entry.start.replace('T', ' ')}）。请确认是否可以移动这段安排。` :
        `${course}在 ${entry.start.replace('T', ' ')} 的原安排超出当前共享时段或每日时长，无法保留原时段。`);
    }
    return refreshReviewEntries({
      entries: [...entries, ...fixed].sort((a, b) => a.start.localeCompare(b.start)),
      unscheduled: best.unscheduled, feasible: issues.length === 0, issues,
    }, input);
  }

  function reviseCourseTime(input, confirmedPlan, examId, {now, schedule = makePlan, targets, trialUnavailable} = {}) {
    const exam = input.exams.find(item => item.id === examId);
    if (!exam || !confirmedPlan) throw new Error('请先打开要调整的科目和正式计划。');
    if (input.mode === 'timed' && exam.windows?.some(window => {
      const start = parseTime(window.start), end = parseTime(window.end);
      const sections = availableSections({mode:'timed',windows:input.windows}, start, end);
      return sections.reduce((total, section) => total + section.end - section.start, 0) !== end - start;
    })) {
      throw new Error('这门课的时段要落在共享可用时段内。请先在「科目管理」中展开「共享可用时段」，补充对应空档。');
    }
    const plan = schedule(input, {now, previous:confirmedPlan.entries, focusExamIds:[examId], lockConfirmedBookings:true, targets, trialUnavailable,
      priorityExamIds:(input.priorityExamIds || []).filter(id => id === examId)});
    const outsideCourse = entry => entry.examId !== examId;
    const inCourse = entry => entry.examId === examId;
    const unscheduled = [...(confirmedPlan.unscheduled || []).filter(outsideCourse), ...plan.unscheduled.filter(inCourse)];
    const issues = [...new Set([...plan.issues,...planIssues(unscheduled,[])])].filter(Boolean);
    return clearDisabledReviews({...plan, unscheduled, issues, feasible:plan.feasible && !unscheduled.some(isRequiredGap),
      entries:[...confirmedPlan.entries.filter(outsideCourse), ...plan.entries.filter(inCourse)]
        .sort((a, b) => a.start.localeCompare(b.start))},input);
  }

  function fitPlan(input, {fitPolicies = [], schedule = makePlan, ...options} = {}) {
    if (!Array.isArray(fitPolicies) || fitPolicies.length > 8) throw new Error('一次最多压缩八门课的复习范围。');
    const exams = new Map((input.exams || []).map(exam => [exam.id, exam]));
    const priorities = options.priorityExamIds ?? input.priorityExamIds ?? [];
    if (!Array.isArray(priorities) || priorities.some(id => !exams.has(id))) {
      throw new Error('优先安排的课程需要属于当前计划。');
    }
    if (options.focusExamIds?.length && priorities.some(id => !options.focusExamIds.includes(id))) {
      throw new Error('只能优先安排本轮要重排的课程。');
    }
    const priorityExamIds = [...new Set(priorities)];
    const policies = [];
    const seen = new Set();
    for (const policy of fitPolicies) {
      const exam = exams.get(policy?.examId);
      if (!exam || seen.has(exam.id)) throw new Error('请为每门需要缩减的课程提供一份有效的取舍顺序。');
      seen.add(exam.id);
      const tasks = new Map(exam.tasks.map(task => [task.id, task]));
      const {keepTaskIds, deferTaskIds} = policy;
      if (!Array.isArray(keepTaskIds) || !Array.isArray(deferTaskIds) ||
          new Set(keepTaskIds).size !== keepTaskIds.length || new Set(deferTaskIds).size !== deferTaskIds.length ||
          [...keepTaskIds, ...deferTaskIds].some(id => !tasks.has(id))) {
        throw new Error(`${exam.title}的核心任务和可暂缓任务需要使用该科的任务编号。`);
      }
      const kept = new Set(keepTaskIds);
      if (deferTaskIds.some(id => kept.has(id))) throw new Error('同一任务不能既保留为核心又列入可暂缓范围。');
      if (deferTaskIds.some(id => tasks.get(id).status !== 'todo')) {
        throw new Error('已完成和待订正任务不能为了缩减复习范围而暂缓。');
      }
      const unfinished = exam.tasks.filter(task => task.status !== 'done');
      if (unfinished.length && !unfinished.some(task => kept.has(task.id) && !task.deferred)) {
        throw new Error(`${exam.title}至少需要保留一项尚需复习的核心任务。`);
      }
      if (keepTaskIds.some(id => tasks.get(id).deferred)) {
        throw new Error('已暂缓的核心任务需要先恢复，才能计入本次保留范围。');
      }
      if (options.focusExamIds?.length && !options.focusExamIds.includes(exam.id)) {
        throw new Error('只能缩减本轮要重排的课程。');
      }
      policies.push({exam, deferTaskIds});
    }

    let next = options.priorityExamIds !== undefined || input.priorityExamIds !== undefined
      ? {...input, priorityExamIds} : input;
    const scheduleOptions = {...options, priorityExamIds};
    let plan = schedule(next, scheduleOptions);
    const deferred = new Map();
    for (const {exam, deferTaskIds} of policies) {
      for (const taskId of deferTaskIds) {
        if (plan.feasible) break;
        const task = next.exams.find(item => item.id === exam.id).tasks.find(item => item.id === taskId);
        if (task.deferred) continue;
        next = {...next, exams: next.exams.map(item => item.id !== exam.id ? item : {
          ...item, tasks: item.tasks.map(task => task.id === taskId ? {...task, deferred: true} : task)
        })};
        deferred.set(exam.id, [...(deferred.get(exam.id) || []), task.title]);
        plan = schedule(next, scheduleOptions);
      }
      if (plan.feasible) break;
    }
    const applied = [...deferred].map(([examId, titles]) => ({exam: exams.get(examId).title, deferred: titles}));
    return {input: next, plan, applied};
  }

  const planner = {makePlan, reviseCourseTime, fitPlan, refreshReviewEntries, clearDisabledReviews, keepCourses, explainPlanConflict,
    examArrivalBlock, examScheduleConflict, studyDeadline, firstRoundConflictDetails,canSplitReview,firstRoundBooked};
  if (typeof module !== 'undefined' && module.exports) module.exports = planner;
  else globalThis.StudyPlannerV2 = planner;
})();
