// No browser, network, model, real timers, or dependencies are required.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('../extension/caption-timing.js');

function make() {
  let time = 0;
  const captions = new NasCaptionTiming(() => time);
  return {
    captions,
    after(ms) { time += ms; },
    push(id, zh = '好的', final = true, en = 'Yes.') {
      return captions.push({id, zh, en, final});
    },
    view(pace) { return captions.view(pace); }
  };
}

test('current window follows both languages and stays within the reading limits', () => {
  const windows = NasCaptionTiming.readingWindows;
  assert.deepEqual(windows('是', 'Yes.'), {primary: 3600, secondary: 1800});
  assert.equal(windows('字'.repeat(25), '').primary, 6600);
  assert.equal(windows('字'.repeat(25), '').secondary, 6600);
  assert.equal(windows('', 'word '.repeat(20)).primary, 7700);
  assert.equal(windows('', 'x'.repeat(100)).primary, 6900);
  assert.equal(windows('字'.repeat(1000), '').primary, 12000);
  assert.equal(windows('字'.repeat(1000), '').secondary, 12000);
});

test('sentence is the default and filters drafts without losing them on a pace switch', () => {
  const {push, view, after} = make();
  push(1, '草稿', false);
  assert.equal(view(), null);
  assert.equal(view('sentence'), null);
  after(900);
  assert.equal(view('live').line.zh, '草稿');
  assert.equal(view('live').delay, 2700);
  push(1, '草稿修订', false);
  assert.equal(view('live').previous, null);
  assert.equal(view('live').line.zh, '草稿修订');
  assert.equal(view('sentence'), null);
  push(1, '正式译文');
  assert.equal(view().line.zh, '正式译文');
  assert.equal(view('live').previous, null);
  assert.equal(view('live').line.final, true);
});

test('live draft temporarily moves a confirmed translation up, then replaces itself', () => {
  const {push, view, after} = make();
  push(1, '前一句还要一些时间才能读完');
  after(900);
  const old = view().delay;
  push(2, '下一句', false);
  assert.equal(view('live').line.id, 2);
  assert.equal(view('live').previous.id, 1);
  assert.equal(view('sentence').line.id, 1);
  assert.equal(view('sentence').delay, old);
  after(100);
  push(2, '第二句定稿');
  assert.equal(view().line.id, 2);
  assert.equal(view().previous.id, 1);
  assert.equal(view().delay, old - 100);
});

test('a new caption is immediate and a long previous line gets its remaining time', () => {
  const {push, view, after} = make();
  push(1, '长'.repeat(30));
  after(1600);
  push(2, '嗯');
  assert.equal(view().line.id, 2);
  assert.equal(view().previous.id, 1);
  assert.equal(view().delay, 6100);
  after(6099);
  assert.equal(view().previous.id, 1);
  assert.equal(view().line.id, 2);
  after(1);
  assert.equal(view(), null);
});

test('a brief previous reply finishes after 1.8s, even if the current line remains', () => {
  const {push, view, after} = make();
  push(1, '好');
  after(1000);
  push(2, '再见');
  assert.equal(view().delay, 800);
  assert.equal(view().previous.zh, '好');
  after(800);
  assert.equal(view().previous, null);
  assert.equal(view().delay, 2800);
  after(2800);
  assert.equal(view(), null);
});

test('avoid a flash of history when a short reply is already read', () => {
  for (const elapsed of [1501, 1799, 1800, 2200, 3601]) {
    const {push, view, after} = make();
    push(1, '好');
    after(elapsed);
    push(2, '下一句');
    assert.equal(view().previous, null);
    assert.equal(view().delay, 3600);
  }
});

test('repaint, changing pace, duplicate packets and late drafts do not restart a timer', () => {
  const {push, view, after} = make();
  push(1, '草稿', false);
  after(200);
  assert.equal(push(1, '草稿', false), false);
  assert.equal(view('live').delay, 3400);
  push(1);
  after(1300);
  for (let i = 0; i < 100; i++) {
    assert.equal(push(1), false);
    assert.equal(push(1, '旧草稿', false), false);
    assert.equal(view(i % 2 ? 'live' : 'sentence').delay, 2300);
  }
  after(2300);
  assert.equal(push(1), false);
  assert.equal(view(), null);
});

test('identical text with distinct IDs is new speech without duplicated rows', () => {
  const {push, view, after} = make();
  push(1);
  after(1200);
  assert.equal(push(2), true);
  assert.equal(view().previous, null);
  assert.equal(view().line.id, 2);
  assert.equal(view().delay, 3600);
  assert.equal(push(1, '迟到'), false);
});

test('pause freezes both deadlines, including a translation that arrives while paused', () => {
  const {captions, push, view, after} = make();
  push(1, '这是一句稍长的中文翻译');
  after(600);
  captions.setPaused(true);
  after(60000);
  captions.setPaused(true);
  push(2, '哦');
  after(60000);
  assert.equal(view().delay, null);
  assert.equal(view().previous.id, 1);
  assert.equal(view().line.id, 2);
  captions.setPaused(false);
  assert.equal(view().delay, 3000);
  after(3000);
  assert.equal(view().previous, null);
  assert.equal(view().delay, 600);
  after(600);
  assert.equal(view(), null);
});

test('seek discards history and drafts, accepts restarted IDs and keeps pause state', () => {
  const {captions, push, view, after} = make();
  push(10, '之前');
  push(11, '当前');
  push(12, '草稿', false);
  captions.setPaused(true);
  captions.reset();
  assert.equal(view(), null);
  assert.equal(view('live'), null);
  push(1, '重新开始');
  after(45000);
  assert.equal(view().delay, null);
  assert.equal(view().previous, null);
  captions.setPaused(false);
  assert.equal(view().delay, 3600);
});

test('rapid speech never creates a backlog and only retains the last completed predecessor', () => {
  const {push, view, after} = make();
  for (let i = 1; i <= 1000; i++) {
    push(i, '连续测试句' + i);
    assert.equal(view().line.id, i);
    assert.equal(view().previous?.id || 0, i - 1);
    after(100);
  }
  after(12000);
  assert.equal(view(), null);
});

test('out-of-order drafts, stale IDs and empty text do not replace a caption', () => {
  const {captions, push, view} = make();
  push(5, '有效');
  assert.equal(captions.push(null), false);
  assert.equal(push(6, '   ', true, ''), false);
  assert.equal(push(4, '旧句'), false);
  assert.equal(view().line.id, 5);
  push(7, '新草稿', false);
  assert.equal(push(6, '旧草稿', false), false);
  assert.equal(view('live').line.id, 7);
  push(6, '上一句的定稿');
  assert.equal(view('live').previous.id, 6);
  assert.equal(view().line.id, 6);
});
