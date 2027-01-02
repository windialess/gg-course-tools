// Only options.js writes this preference. Never reread during an active lesson.
(() => {
  const normalize = value => value === 'timer' ? 'timer' : 'playback';
  async function read(area = chrome.storage.local) {
    const data = await area.get(['lessonMode']);
    return normalize(data.lessonMode);
  }
  async function save(value, area = chrome.storage.local) {
    if (normalize(value) !== value) throw Error('unknown lesson mode');
    await area.set({lessonMode:value});
  }
  async function readMuted(area=chrome.storage.local) {
    return (await area.get(['allowMutedStart'])).allowMutedStart===true;
  }
  globalThis.LessonMode = { normalize, read, save, readMuted };
})();
