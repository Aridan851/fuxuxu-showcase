(function () {
  'use strict';

  const minute = 60_000;
  const defaultTransitionMinutes = 5;

  function localTime(value) {
    const date = new Date(value);
    const pad = part => String(part).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function parseTime(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return NaN;
    const timestamp = new Date(value).getTime();
    return Number.isFinite(timestamp) && localTime(timestamp) === value ? timestamp : NaN;
  }

  function wholeMinutes(value) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(0, Math.floor(number)) : 0;
  }

  function mergeIntervals(ranges, start, end) {
    const sorted = ranges.map(range => ({
      start: Math.max(start, parseTime(range.start)),
      end: Math.min(end, parseTime(range.end)),
    })).filter(range => range.end > range.start).sort((a, b) => a.start - b.start);
    const merged = [];
    for (const range of sorted) {
      const last = merged[merged.length - 1];
      if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
      else merged.push(range);
    }
    return merged;
  }

  function availableSections(input, start, end) {
    const openings = input.mode === 'timed'
      ? mergeIntervals(input.windows || [], start, end) : [{start, end}];
    const occupied = mergeIntervals(input.busy || [], start, end);
    const sections = [];

    function addByDay(from, to) {
      while (from < to) {
        const midnight = new Date(from).setHours(24, 0, 0, 0);
        const stop = Math.min(to, midnight);
        sections.push({start: from, end: stop, date: localTime(from).slice(0, 10)});
        from = stop;
      }
    }

    let firstBlock = 0;
    for (const opening of openings) {
      let cursor = opening.start;
      while (firstBlock < occupied.length && occupied[firstBlock].end <= cursor) firstBlock++;
      for (let index = firstBlock; index < occupied.length; index++) {
        const block = occupied[index];
        if (block.start >= opening.end) break;
        addByDay(cursor, block.start);
        cursor = Math.max(cursor, block.end);
        if (cursor >= opening.end) break;
      }
      addByDay(cursor, opening.end);
    }
    return sections;
  }

  function calendar(input, sections, {transitionMinutes = defaultTransitionMinutes, bufferFields} = {}) {
    const dailyLimit = Math.min(1440, wholeMinutes(input.dailyLimit));
    const used = new Map();
    const days = sections.map(section => ({...section, bookings: []}));
    const budgetCourses = new Set(input.sessionBudget?.examIds || []);
    let sessionRemaining = input.sessionBudget?.minutes ?? Infinity;
    const countsInSession = booking => booking && budgetCourses.has(booking.examId);
    const sessionBuffer = (left,right) => budgetCourses.size && right && budgetCourses.has(bufferFields?.(right)?.examId ?? right.examId)
      ? bufferBetween(left,right) : 0;
    for (const record of input.spent || []) {
      used.set(record.date, (used.get(record.date) || 0) + wholeMinutes(record.minutes));
    }

    function transition(left, right) {
      return left && right && left.key !== right.key ? transitionMinutes : 0;
    }

    function bufferBetween(left, right) {
      const duration = transition(left, right);
      return duration && right.start - left.end === duration * minute ? duration : 0;
    }

    function gapFor(section, index, item, deadline, earliest) {
      const left = section.bookings[index - 1];
      const right = section.bookings[index];
      const before = transition(left, item);
      const after = transition(item, right);
      const from = Math.max(earliest, left ? left.end + before * minute : section.start);
      const to = Math.min(deadline, right ? right.start - after * minute : section.end);
      const dayLimit = input.dailyLimits?.[section.date] ?? input.dailyBaseLimit ?? dailyLimit;
      const budget = Math.min(dailyLimit, wholeMinutes(dayLimit)) - (used.get(section.date) || 0);
      return {left, right, from, to, oldBuffer: bufferBetween(left, right), budget};
    }

    function fitInGap(item, length, gap, {from, to, backwards, preferred}) {
      const {left, right, budget, oldBuffer} = gap;
      const split = item.splittable && !preferred;
      const capacity = Math.floor((to - from) / minute);
      const key = item.key;
      const limited = countsInSession(item);
      const oldSessionBuffer = sessionBuffer(left,right);
      function slot(minutes) {
        const start = preferred ? preferred.start : backwards ? to - minutes * minute : from;
        const candidate = {key, examId:item.examId, start, end: start + minutes * minute, minutes};
        const bufferMinutes = bufferBetween(left, candidate) + bufferBetween(candidate, right) - oldBuffer;
        const sessionSpent = (limited ? minutes : 0) + sessionBuffer(left,candidate) + sessionBuffer(candidate,right) - oldSessionBuffer;
        return {...candidate, spent: minutes + bufferMinutes, sessionSpent};
      }

      let minutes = preferred ? preferred.minutes : length;
      if (split) {
        // One end is fixed; shortening frees the buffer at the other end
        // only when the original slice bordered that neighbor.
        const anchoredBuffer = backwards ? bufferBetween({key, end: to}, right) :
          bufferBetween(left, {key, start: from});
        minutes = Math.min(length, capacity, budget + oldBuffer - anchoredBuffer);
        if (limited) minutes = Math.min(minutes,sessionRemaining + oldSessionBuffer);
      }
      if (minutes <= 0 || minutes > capacity || minutes > length || (!item.splittable && minutes !== length)) return;
      let candidate = slot(minutes);
      if (split && candidate.sessionSpent > sessionRemaining && limited) {
        minutes -= candidate.sessionSpent - sessionRemaining;
        if (minutes < 1) return;
        candidate = slot(minutes);
      }
      if (split && candidate.spent > budget && minutes > 1) candidate = slot(minutes - 1);
      if (candidate.start < from || candidate.end > to || candidate.spent > budget || candidate.sessionSpent > sessionRemaining) return;
      return candidate;
    }

    function place(item, length, {deadline, earliest = -Infinity, backwards = false, preferred} = {}) {
      if (!length || !Number.isFinite(deadline)) return;
      const preferredStart = preferred?.start;
      for (let sectionOffset = 0; sectionOffset < days.length; sectionOffset++) {
        const section = days[backwards ? days.length - 1 - sectionOffset : sectionOffset];
        if (section.start >= deadline) {
          if (!backwards) break;
          continue;
        }
        if (section.end <= earliest) continue;
        if (preferred && (section.start > preferredStart || section.end <= preferredStart)) continue;
        for (let offset = 0; offset <= section.bookings.length; offset++) {
          const index = backwards ? section.bookings.length - offset : offset;
          const gap = gapFor(section, index, item, deadline, earliest);
          const windows = item.windows ?? [{start: gap.from, end: gap.to}];
          for (let i = 0; i < windows.length; i++) {
            const window = windows[backwards ? windows.length - i - 1 : i];
            const from = Math.max(window.start, gap.from);
            const to = Math.min(window.end, gap.to);
            const placement = fitInGap(item, length, gap, {from, to, backwards, preferred});
            if (!placement) continue;
            const {start, end, minutes, spent, sessionSpent} = placement;
            section.bookings.splice(index, 0, {...item, start, end, minutes, date: section.date});
            used.set(section.date, (used.get(section.date) || 0) + spent);
            sessionRemaining -= sessionSpent;
            return {minutes, end};
          }
        }
      }
    }

    function bookings() {
      const output = [];
      for (const section of days) {
        let previous;
        for (const booking of section.bookings) {
          if (previous && previous.key === booking.key && previous.end === booking.start) {
            previous.end = booking.end;
            previous.minutes += booking.minutes;
            continue;
          }
          const duration = bufferBetween(previous, booking);
          if (duration) {
            const start = previous.end;
            output.push({...bufferFields?.(booking), taskId: `buffer:${localTime(start)}`,
              date: section.date, start, end: start + duration * minute, minutes: duration,
              kind: 'buffer', title: '休息与整理'});
          }
          previous = {...booking};
          output.push(previous);
        }
      }
      return output;
    }

    return {place, bookings};
  }

  function makeSchedule(input) {
    const invalid = issues => ({entries: [], unscheduled: [], feasible: false, issues});
    const start = parseTime(input?.start);
    const end = parseTime(input?.end);
    if (!(end > start)) return invalid(['请提供有效且结束晚于开始的计划时间']);
    if (input.mode !== 'timed' && input.mode !== 'daily') return invalid(['请选择按时段或按天排程']);

    const isDuration = value => Number.isSafeInteger(value) && value >= 0;
    const isDate = value => typeof value === 'string' && Number.isFinite(parseTime(`${value}T12:00`));
    const isRangeList = value => Array.isArray(value) && Array.from(value).every(range =>
      parseTime(range?.end) > parseTime(range?.start));
    if (!isDuration(input.dailyLimit) || (input.transitionMinutes !== undefined && !isDuration(input.transitionMinutes))) {
      return invalid(['请使用非负整数分钟设置每日上限和整理间隔']);
    }
    if ((input.windows !== undefined && !isRangeList(input.windows)) ||
        (input.busy !== undefined && !isRangeList(input.busy))) {
      return invalid(['可用时段和占用时段必须包含有效的起止时间']);
    }
    if (input.dailyLimits !== undefined && (!input.dailyLimits || typeof input.dailyLimits !== 'object' ||
        Array.isArray(input.dailyLimits) || Object.entries(input.dailyLimits).some(([date, limit]) =>
          !isDate(date) || !isDuration(limit)))) return invalid(['每日时长覆盖值需要有效日期和非负整数分钟']);
    if (input.spent !== undefined && (!Array.isArray(input.spent) || Array.from(input.spent).some(record =>
      !isDate(record?.date) || !isDuration(record?.minutes)))) return invalid(['已用时长需要有效日期和非负整数分钟']);
    if (!Array.isArray(input.tasks)) return invalid(['请提供任务列表']);

    const tasks = new Map();
    for (const task of input.tasks) {
      if (typeof task?.id !== 'string' || !task.id.trim() || tasks.has(task.id)) {
        return invalid(['每个任务需要唯一的非空 ID']);
      }
      const deadline = task.deadline === undefined ? end : Math.min(end, parseTime(task.deadline));
      if (typeof task.title !== 'string' || !task.title.trim() || !isDuration(task.minutes) || !task.minutes ||
          !['required', 'optional'].includes(task.priority) || !Number.isFinite(deadline) ||
          (task.dependsOn !== undefined && !Array.isArray(task.dependsOn)) ||
          (task.splittable !== undefined && typeof task.splittable !== 'boolean') ||
          (task.completed !== undefined && typeof task.completed !== 'boolean')) {
        return invalid([`任务 ${task.id} 的标题、时长、优先级、截止时间或依赖设置无效`]);
      }
      tasks.set(task.id, {...task, deadline, dependsOn: task.dependsOn || []});
    }

    const visiting = new Set();
    const validated = new Set();
    function checkDependencies(task) {
      if (validated.has(task.id)) return;
      if (visiting.has(task.id)) return `任务 ${task.id} 存在循环依赖`;
      visiting.add(task.id);
      for (const id of task.dependsOn) {
        if (!tasks.has(id)) return `任务 ${task.id} 的前置任务 ${String(id)} 不存在`;
        const issue = checkDependencies(tasks.get(id));
        if (issue) return issue;
      }
      visiting.delete(task.id);
      validated.add(task.id);
    }
    for (const task of tasks.values()) {
      const issue = checkDependencies(task);
      if (issue) return invalid([issue]);
    }

    const schedule = calendar(input, availableSections(input, start, end), {transitionMinutes: input.transitionMinutes});
    const finishedAt = new Map();
    const unscheduled = [];
    function allocate(task) {
      if (task.completed) return start;
      if (finishedAt.has(task.id)) return finishedAt.get(task.id);
      let earliest = start;
      let reason;
      let remaining = task.minutes;
      for (const id of task.dependsOn) {
        const finish = allocate(tasks.get(id));
        if (!Number.isFinite(finish)) {
          reason = `前置任务 ${id} 未完整排入计划`;
          break;
        }
        earliest = Math.max(earliest, finish);
      }
      if (!reason) {
        const item = {key: task.id, taskId: task.id, title: task.title, kind: 'task', splittable: task.splittable};
        while (remaining) {
          const placed = schedule.place(item, remaining, {deadline: task.deadline, earliest});
          if (!placed) break;
          remaining -= placed.minutes;
          earliest = placed.end;
        }
      }
      if (remaining) {
        reason ||= `${task.title}在截止前缺少 ${remaining} 分钟可用时段`;
        unscheduled.push({taskId: task.id, minutes: remaining, priority: task.priority, reason});
        finishedAt.set(task.id, NaN);
        return NaN;
      }
      finishedAt.set(task.id, earliest);
      return earliest;
    }

    const ordered = [...tasks.values()].sort((a, b) => Number(a.priority === 'optional') -
      Number(b.priority === 'optional') || a.deadline - b.deadline);
    for (const task of ordered) allocate(task);

    const entries = schedule.bookings().map(({taskId, date, start: from, end: to, minutes, kind, title}) =>
      ({taskId, date, start: localTime(from), end: localTime(to), minutes, kind, title}));
    const issues = [...new Set(unscheduled.filter(item => item.priority === 'required').map(item => item.reason))];
    return {entries, unscheduled, feasible: issues.length === 0, issues};
  }

  const scheduler = {makeSchedule, minute, localTime, parseTime, wholeMinutes, availableSections, calendar};
  if (typeof module !== 'undefined' && module.exports) module.exports = scheduler;
  else globalThis.StudyScheduler = scheduler;
})();
