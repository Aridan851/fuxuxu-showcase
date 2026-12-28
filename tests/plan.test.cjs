const {test} = require('node:test');
const assert = require('node:assert/strict');
const {simulate} = require('../src/scenario.js');
const {makeSchedule} = require('../src/scheduler.js');

test('60 分钟：核对时间缺口及实际受影响的单元', () => {
  const plan = simulate(60);
  assert.deepEqual([plan.capacity,plan.study,plan.rest,plan.gap],[300,280,20,45]);
  assert.equal(plan.feasible,false);
  assert.deepEqual(plan.unscheduled.map(x => [x.taskId,x.minutes]),[['t4',45]]);
  assert.equal(plan.days[4].entries.find(x => x.title==='二次型').minutes,20);
});

test('75 分钟：练习和订正均完整排入', () => {
  const plan = simulate(75);
  assert.deepEqual([plan.capacity,plan.study,plan.rest,plan.gap],[375,325,20,0]);
  assert.equal(plan.feasible,true);
  const tasks = plan.days.flatMap(d => d.entries);
  for (let i=0;i<5;i++) {
    const pieces = tasks.filter(t => t.taskId === 't' + i);
    assert.equal(pieces.reduce((n,t) => n+t.practiceMinutes,0),50);
    assert.equal(pieces.reduce((n,t) => n+t.correctionMinutes,0),15);
  }
});

test('65 分钟：每天一个单元，无同日切换；64 分钟则不够', () => {
  assert.ok(!simulate(64).feasible);
  const plan = simulate(65);
  for (const day of plan.days) {
    assert.deepEqual([day.study,day.rest,day.entries.length],[65,0,1]);
  }
  assert.equal(plan.gap,0);
});

test('第三天占用：不把任务放进冲突区间', () => {
  assert.equal(simulate(65,true).gap,65);
  assert.equal(simulate(75,true).gap,45);
  assert.equal(simulate(86,true).feasible,false);
  assert.equal(simulate(87,true).feasible,true);
  assert.deepEqual(simulate(87,true).days[2].entries,[]);
});

test('逐分钟核对 102 种输入的收支、时间上限与重叠', () => {
  for (const busy of [false,true]) {
    for (let m=40; m<=90; m++) {
      const p = simulate(m,busy);
      assert.equal(p.gap,p.unscheduled.reduce((n,t) => n+t.minutes,0));
      assert.ok(p.study + p.rest <= p.capacity);
      assert.equal(p.feasible,p.gap===0);
      for (const d of p.days) {
        assert.ok(d.study + d.rest <= (d.busy ? 0 : m));
        let previous = d.date + 'T10:00';
        for (const e of d.entries) {
          assert.ok(e.start>=previous && e.end<=d.date+'T11:30');
          assert.ok(e.start<e.end);
          previous=e.end;
        }
      }
    }
  }
});

test('试排相互独立，外部更改不会污染下一轮', () => {
  const before=simulate(75);
  const another=simulate(75);
  another.days[0].entries.length=0;
  simulate(50,true);
  assert.deepEqual(simulate(75),before);
});

test('无效的示例时长会被拒绝', () => {
  for(const value of [null,0,39,90.1,100,NaN,'75']) assert.throws(()=>simulate(value),RangeError);
});

test('通用排程器识别前置任务的循环依赖', () => {
  const tasks=['x','y'].map((id,i)=>({id, title:id, minutes:10, priority:'required', dependsOn:[i?'x':'y']}));
  const p=makeSchedule({now:'2026-12-17T10:00',start:'2026-12-17T10:00',end:'2026-12-17T11:30',mode:'timed',windows:[{start:'2026-12-17T10:00',end:'2026-12-17T11:30'}],dailyLimit:60,tasks});
  assert.equal(p.feasible,false);
  assert.match(p.issues.join(' '),/循环依赖/);
});
