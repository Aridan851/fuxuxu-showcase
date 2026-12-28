// One reproducible, fictional exam week. No filesystem, clock, cookies or API calls.
(function () {
  'use strict';
  const planner = typeof module !== 'undefined' && module.exports
    ? require('./planner.js') : globalThis.StudyPlannerV2;
  const topics = ['矩阵运算', '向量空间', '线性方程组', '特征值与特征向量', '二次型'];
  const dates = Array.from({length: 5}, (_, i) => '2026-12-' + (17 + i));
  const now = '2026-12-16T12:35';
  const windows = dates.map(date => ({start: date + 'T10:00', end: date + 'T11:30'}));

  function simulate(dailyLimit = 60, busyDay = false) {
    if (!Number.isInteger(dailyLimit) || dailyLimit < 40 || dailyLimit > 90) {
      throw new RangeError('每日上限需要在 40 到 90 分钟之间');
    }
    const tasks = topics.map((title, i) => ({
      title, id: 't' + i, criterion: '独立答题，核对过程', category: '练习',
      status: 'todo', practice: 50, correction: 15, priority: 'required',
      tags: [], splittable: true
    }));
    const exam = {
      id: 'm', title: '线性代数', examDate: '2026-12-22',
      deadline: '2026-12-22T00:00', reviewEnabled: false, reviewMinutes: 0, tasks
    };
    const input = {
      mode: 'timed', windows, dailyLimit, spent: [],
      busy: busyDay ? [windows[2]] : [], exams: [exam]
    };
    const plan = planner.makePlan(input, {now});
    const sum = items => items.reduce((v, item) => v + item.minutes, 0);
    const days = dates.map((date, i) => {
      const entries = plan.entries.filter(item => item.date === date);
      const rest = sum(entries.filter(item => item.kind === 'buffer'));
      return {date, entries, rest, study: sum(entries) - rest, busy: i === 2 && !!busyDay};
    });
    const required = tasks.reduce((v, t) => v + t.practice + t.correction, 0);
    const study = days.reduce((n, d) => n + d.study, 0);
    const rest = days.reduce((n, d) => n + d.rest, 0);
    const capacity = dailyLimit * (busyDay ? 4 : 5);
    return {dailyLimit, busyDay, days, required, study, rest, capacity,
      gap: required - study, feasible: plan.feasible, unscheduled: plan.unscheduled};
  }

  const demo = {simulate, topics};
  if (typeof module !== 'undefined' && module.exports) module.exports = demo;
  else globalThis.StudyDemo = demo;
})();
