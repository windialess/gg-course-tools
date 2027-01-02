// No shared page commands. Only the companion extension can query the switch.
export function coordinator(api) {
  const timer=api.runtime.getManifest?.().externally_connectable?.ids?.[0];
  const listUrl='https://edu.gg.go.kr/front/mycampus/MyhomeAction.do?method=listStudy';
  const store=api.storage.local;
  let restoring=false;
  async function signal(enabled) {
    if (!timer || !api.runtime.sendMessage) return false;
    try {
      const reply=await api.runtime.sendMessage(timer,{type:'MONITOR_SWITCH',enabled});
      return reply?.ok===true;
    } catch { return false; }
  }
  api.runtime.onMessageExternal?.addListener((m,sender,reply)=>{
    if (!timer || sender.id!==timer || m?.type!=='MONITOR_STATE') return;
    store.get(['automationOff','verifySession']).then(r=>reply({off:r.automationOff===true,verify:!!r.verifySession}),()=>reply({off:true}));
    return true;
  });
  async function remember(tab) {
    const old=(await store.get(['listAnchor'])).listAnchor;
    if (old?.id!==tab.id || old.at) await store.set({listAnchor:{id:tab.id,at:0}});
  }
  async function restore(isList) {
    if (restoring || !api.tabs.create) return false;
    restoring=true;
    try {
      const {listAnchor:a,settings,automationOff}=await store.get(['listAnchor','settings','automationOff']);
      if (!a || automationOff || !settings?.enabled || (a.at && Date.now()-a.at<180000)) return false;
      const tabs=await api.tabs.query({});
      if (!tabs.length || tabs.some(t=>isList(t.pendingUrl||t.url) ||
          t.id===a.id || /^https:\/\/edu\.gg\.go\.kr\/[^?]*(login|auth)/i.test(t.url||''))) return false;
      await store.set({listAnchor:{id:null,at:Date.now()}});
      if (!(await store.get(['settings'])).settings?.enabled) return false;
      const created=await api.tabs.create({url:listUrl,active:false});
      if (created?.id!=null) await store.set({listAnchor:{id:created.id,at:Date.now()}});
      return true;
    } finally { restoring=false; }
  }
  async function allowNext(tabId) {
    if (!timer || !Number.isInteger(tabId)) return false;
    try {
      const reply=await api.runtime.sendMessage(timer,{type:'PLAYER_DIALOG',tabId});
      const gate=await store.get(['settings','automationOff','verifySession']);
      return reply?.ok===true && gate.settings?.enabled===true && !gate.automationOff && !gate.verifySession;
    } catch {return false;}
  }
  async function afterNext(tabId) {
    if (!timer || !Number.isInteger(tabId)) return;
    try { await api.runtime.sendMessage(timer,{type:'PLAYER_DIALOG_CLOSED',tabId}); }
    catch { /* Older companions still recheck on their heartbeat. */ }
  }
  return {signal,remember,restore,allowNext,afterNext};
}
