const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const root=path.join(__dirname,'..');
const sandbox={URL,Date,Intl,console};sandbox.globalThis=sandbox;
vm.runInNewContext(fs.readFileSync(path.join(root,'player-url.js'),'utf8'),sandbox);
vm.runInNewContext(fs.readFileSync(path.join(root,'core.js'),'utf8'),sandbox);
vm.runInNewContext(fs.readFileSync(path.join(root,'diagnostics.js'),'utf8'),sandbox);
const P=sandbox.LessonCore.playerInfo;
assert.equal(P('https://study.hunet.co.kr/Study/Main.aspx?courseCd=TEST&chapterNo=0101').chapter,'0101');
assert.equal(P('https://smartlearning.hunet.co.kr/LearningModule?courseCd=TEST&processCd=process&chapterNo=0101&userId=SECRET').course,'TEST');
assert.equal(P('https://smartlearning.hunet.co.kr/LearningModule?courseCd=TEST&processCd=process&chapterNo=0101&userId=SECRET').path,'/LearningModule');
assert.equal(P('https://smartlearning.hunet.co.kr/Home/Index_9242.aspx?courseCd=TEST&chapterNo=0101'),null);
assert.equal(P('https://evil.example/LearningModule?courseCd=TEST&chapterNo=0101'),null);
const d=sandbox.LessonDiag;
const summary=d.stateSummary({phase:'opening',title:'SENSITIVE',fingerprint:'SECRET',course:'SECRET',nonce:'SECRET',queue:[{number:1,chapter:'SECRET'}],index:0,homeTab:1});
assert.ok(!JSON.stringify(summary).includes('SECRET'));
assert.equal(d.tabPath('https://smartlearning.hunet.co.kr/LearningModule?userId=SECRET&accessToken=secret').path,'/LearningModule');
assert.ok(!JSON.stringify(d.tabPath('https://smartlearning.hunet.co.kr/LearningModule?userId=SECRET')).includes('SECRET'));
const ev=d.safeEvent('open-ack',{chapterNumber:1,userId:'SECRET',path:'/LearningModule',reason:'ok'});
assert.ok(!JSON.stringify(ev).includes('SECRET'));
assert.equal(ev.facts.path,'/LearningModule');
const manifest=JSON.parse(fs.readFileSync(path.join(root,'manifest.json'),'utf8'));
const broadPlayer=manifest.content_scripts.find(x=>x.js.includes('player.js'));
assert.ok(broadPlayer?.matches.includes('https://*.hunet.co.kr/*'));
assert.ok(broadPlayer?.exclude_matches.includes('https://*.hunet.co.kr/Home/*'));
assert.ok(broadPlayer.js.includes('core.js'));
assert.equal(manifest.version,'0.6.6');
assert.deepEqual(manifest.host_permissions,['https://*.hunet.co.kr/*','https://edu.gg.go.kr/study/*']);
assert.ok(manifest.permissions.includes('downloads'));
// Accept new video player paths and even new Hunet subdomains.
for(const url of [
  'https://smartlearning.hunet.co.kr/LearningModule/watch?courseCd=TEST&chapterNo=0101',
  'https://study.hunet.co.kr/Mov/Player/Default.aspx?courseCd=TEST&chapterNo=0101',
  'https://lms.hunet.co.kr/LearningPlayer/Launch?courseCd=TEST&chapterNo=0101',
  'https://newsite.hunet.co.kr/lecture/watch?course_cd=TEST&chapter_no=0101'
]) assert.equal(P(url)?.chapter,'0101',url);
// Do not mistakenly attach to a course list, even if it contains the same params.
for(const url of [
  'https://smartlearning.hunet.co.kr/Home/Index_9242.aspx?courseCd=TEST&chapterNo=0101',
  'https://smartlearning.hunet.co.kr/home/Another.aspx?courseCd=TEST&chapterNo=0101',
  'https://lms.hunet.co.kr/LearningList?courseCd=TEST&chapterNo=0101',
  'https://lms.hunet.co.kr/MyClass/CourseHome.aspx?courseCd=TEST&chapterNo=0101',
  'https://lms.hunet.co.kr/StudyList.aspx?courseCd=TEST&chapterNo=0101',
  'https://lms.hunet.co.kr/?courseCd=TEST&chapterNo=0101',
  'https://study.hunet.co.kr/Study/Main.aspx?courseCd=TEST',
  'http://study.hunet.co.kr/Study/Main.aspx?courseCd=TEST&chapterNo=0101',
  'https://lms.hunet.co.kr.evil.test/LearningPlayer?courseCd=TEST&chapterNo=0101',
  'https://evil.test/LearningPlayer?courseCd=TEST&chapterNo=0101'
]) assert.equal(P(url),null,url);
assert.equal(d.tabPath('https://newsite.hunet.co.kr/LearningPlayer/Launch?userId=SECRET&courseCd=TEST').path,'[other-path]');
assert.ok(!JSON.stringify(d.tabPath('https://newsite.hunet.co.kr/LearningPlayer/Launch?userId=SECRET')).includes('SECRET'));
console.log('Smoke tests passed: partial player URLs, list exclusions, diagnostics, and manifest.');

assert.equal(sandbox.LessonCore.isDailyQuotaNotice('1일 최대 6차시 학습 가능합니다.'),false);
assert.equal(sandbox.LessonCore.isDailyQuotaNotice('오늘 학습 가능한 차시를 초과했습니다.'),true);
assert.equal(sandbox.LessonCore.isDailyQuotaNotice('오늘은 더 이상 학습할 수 없습니다.'),true);
assert.equal(sandbox.LessonCore.isFatalPlayerNotice('동영상을 재생할 수 없습니다.'),true);
assert.equal(sandbox.LessonCore.isFatalPlayerNotice('학습시 오류 시 대처법'),false);
assert.ok(manifest.content_scripts.find(x=>x.js.includes('quota-monitor.js'))?.all_frames);
const pausedLesson={phase:'waiting',mode:'playback',queue:[{number:1}],index:0,observation:{status:'paused'}};
assert.match(sandbox.LessonCore.describe({...pausedLesson,autoPlay:'blocked'}),/자동 재생이 차단/);
assert.match(sandbox.LessonCore.describe({...pausedLesson,autoPlay:'started'}),/일시정지/);
