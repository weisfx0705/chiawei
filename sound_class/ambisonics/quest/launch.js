// In the installed immersive PWA, launching the icon is the user gesture.
// In a normal browser, keep the original lesson's start and VR buttons.
(async () => {
  if (window.getDigitalGoodsService === undefined || !navigator.xr?.isSessionSupported) return;
  try {
    if (!await navigator.xr.isSessionSupported('immersive-vr') || started || session) return;
    await $('vr').onclick();
    const xr = session;
    if (!xr) return;
    xr.addEventListener('end', () => { if (started) pause(); }, {once:true});
    xr.addEventListener('visibilitychange', () => {
      if (xr.visibilityState !== 'visible' && intent) pause();
    });
    // Use the lesson's existing initialization, playback and WebXR select handler.
    const ready = enter();
    const timer = setTimeout(() => {
      if (session === xr && !started) xr.end().catch(() => {});
    }, 18000);
    try { await ready; } finally { clearTimeout(timer); }
    if (session !== xr) { if (started) pause(); return; }
    if (!started) await xr.end();
  } catch {
    if (session) await session.end().catch(() => {});
    error('無法自動進入 VR，請按開始播放後選擇進入 VR。');
  }
})();
