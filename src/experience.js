(() => {
  'use strict';
  const {simulate, topics} = window.StudyDemo;
  const byId = id => document.getElementById(id);
  const label = (id, text) => { byId(id).textContent = text; };
  const minimum = [false, true].map(busy => {
    for (let m = 40; m <= 90; m++) if (simulate(m,busy).feasible) return m;
    return null;
  });
  const defaults = () => ({dailyLimit: 90, busyDay: false});
  let applied = defaults();
  let selected = 1;
  const preview = () => simulate(Number(byId('limit').value), byId('busy').checked);
  const matches = p => applied.dailyLimit === p.dailyLimit && applied.busyDay === p.busyDay;
  const showClock = t => t.slice(-5);
  function describe(day) {
    if (day.busy) return ['临时有事，全天不排复习任务。'];
    if (!day.entries.length) return ['已排完所有任务，这个时段留空。'];
    return day.entries.map(e => showClock(e.start) + ' ' + (e.kind === 'buffer'
      ? '间歇 ' + e.minutes + ' 分'
      : e.title + ' ' + [[e.practiceMinutes, '练习'],[e.correctionMinutes, '订正']]
        .filter(([n]) => n).map(([n,part]) => part + n + '分').join('、')));
  }
  function selectDay(p) {
    const d = p.days[selected];
    document.querySelectorAll('.day').forEach((b,i) => b.setAttribute('aria-pressed',i === selected));
    const title = document.createElement('b');
    title.textContent = '12 月 ' + d.date.slice(-2) + ' 日';
    byId('detail').replaceChildren(title, ...describe(d).map(t => {
      const line = document.createElement('span');
      line.textContent = t;
      return line;
    }));
  }
  function drawDays(p) {
    const bar = (n, type) => n ? '<i class="' + type + '" style="width:' + n / 90 * 100 + '%"></i>' : '';
    byId('chart').replaceChildren(...p.days.map((d,i) => {
      const b = document.createElement('button');
      b.className = 'day' + (d.busy ? ' off' : '');
      const parts = d.entries.map(e => e.kind === 'buffer'
        ? bar(e.minutes,'pause') : bar(e.practiceMinutes,'practice') + bar(e.correctionMinutes,'fix')).join('');
      const date = d.date.slice(5).replace('-', '/');
      b.setAttribute('aria-label', date + ' ' + describe(d).join('，'));
      b.title = describe(d).join('\n');
      b.innerHTML = '<span class="when">' + date + '</span><span class="band" style="--max:' +
        p.dailyLimit / 90 * 100 + '%">' + parts + '</span><span class="numbers">' +
        (d.busy ? '占用' : d.study + ' 分') + '</span>';
      b.addEventListener('click', () => { selected = i; selectDay(p); });
      return b;
    }));
    selectDay(p);
  }
  function render(message) {
    const p = preview();
    label('num', p.dailyLimit);
    byId('limit').setAttribute('aria-valuetext', p.dailyLimit + ' 分钟');
    document.querySelectorAll('[data-min]').forEach(b => b.setAttribute('aria-pressed',Number(b.dataset.min) === p.dailyLimit));
    const stats = [['可用上限',p.capacity],['已排学习',p.study],['间歇',p.rest],['还差',p.gap]];
    byId('stats').innerHTML = stats.map(([title,n],i) =>
      '<div>' + title + ' / 分<b class="' + (i === 3 ? (n ? 'loss' : 'zero') : '') + '">' + n + '</b></div>').join('');
    const min = minimum[Number(p.busyDay)];
    byId('verdict').classList.toggle('ok',p.feasible);
    label('result', p.gap ? '还差 ' + p.gap + ' 分钟' : '五个单元都排下了');
    const missed = p.unscheduled.map(g => topics[Number(g.taskId.slice(1))]).filter(Boolean);
    label('note',p.gap
      ? '共需 ' + p.required + ' 分钟。' + (missed.length===1 ? '“' + missed[0] + '”还没排完。' : '还有 ' + missed.length + ' 个单元未排完。')
      : p.dailyLimit === 65 && !p.busyDay ? '每天一组练习和订正，无需在同一天切换单元。'
      : '练习和订正共 ' + p.required + ' 分钟，另有 ' + p.rest + ' 分钟间歇。');
    const tryOther = p.dailyLimit === min;
    byId('hint').dataset.value = tryOther ? min-1 : min;
    label('hint',tryOther ? '少 1 分钟试试 →' : '试试最低可行上限 ' + min + ' 分 →');
    label('status', matches(p) ? '当前计划' : '试排预览');
    label('current','当前计划　每天 ' + applied.dailyLimit + ' 分钟' + (applied.busyDay ? ' · 19 日留空' : ' · 5 天可用'));
    label('event', message || (matches(p) ? '预览与当前计划一致。' : p.gap
      ? '还有必做任务未排入。当前计划保持不变。' : '试排可行。确认应用后才会替换此页的计划。'));
    byId('restore').disabled = matches(p);
    byId('apply').disabled = !p.feasible || matches(p);
    drawDays(p);
  }
  function setLimit(value) { byId('limit').value = value; render(); }
  function use(values, message) {
    byId('limit').value = values.dailyLimit;
    byId('busy').checked = values.busyDay;
    selected = values.busyDay ? 2 : 1;
    render(message);
  }
  byId('limit').addEventListener('input', () => render());
  document.querySelectorAll('[data-min]').forEach(b => b.addEventListener('click',() => setLimit(b.dataset.min)));
  byId('busy').addEventListener('change',() => { selected = 2; render(); });
  byId('hint').addEventListener('click',() => setLimit(byId('hint').dataset.value));
  byId('apply').addEventListener('click',() => {
    const p = preview();
    if (!p.feasible || matches(p)) return;
    applied = {dailyLimit:p.dailyLimit, busyDay:p.busyDay};
    render('已应用到本页示例。可以继续试排其他方案。');
  });
  byId('restore').addEventListener('click',() => use(applied,'已撤回试排，当前计划未变。'));
  byId('reset').addEventListener('click',() => { applied = defaults(); use({dailyLimit:60,busyDay:false}); });
  const video = document.querySelector('video');
  document.querySelector('.videoLink[href="#watch"]').addEventListener('click', () => {
    video.play().catch(() => { video.focus(); });
  });
  window.addEventListener('hashchange', () => {
    if (location.hash !== '#watch') video.pause();
  });
  for (const [id,src,text] of [
    ['compare','comparison','两种上限的试排结果并列展示，用户的原计划保持不变。'],
    ['schedule','timetable','原计划每天最多安排 90 分钟。第一天有两段学习和一次 5 分钟的间歇。']
  ]) {
    byId(id).addEventListener('click',() => {
      byId('screen').src = 'assets/' + src + '.png';
      byId('screen').alt = text;
      label('caption', text);
      for (const x of ['compare','schedule']) byId(x).setAttribute('aria-pressed',id === x);
    });
  }
  render();
})();
