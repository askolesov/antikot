'use strict';
// Settings shared by the tablet page (app.js) and the phone remote (remote.html).
window.ANTIKOT_SPEC = (() => {
  const DEF = { mode: 'deter', sound: 'hiss', volume: 0.7, detector: 'yamnet', thr: 0.6, minDb: -90, needHits: 3, hitWin: 8, maxGain: 30, soundMinDb: -62,
    cooldown: 15, maxSounds: 3, pre: 3, minAfter: 8, tail: 4, maxLen: 60, candMin: 0.15, loudDb: 25, saveCands: 'no', saveMinHits: 1 };
  const SPEC = [
    { k: 'mode', l: 'Mode', opts: [['deter', 'Deter with a sound'], ['observe', 'Only listen and record']] },
    { k: 'sound', l: 'Sound', opts: [['hiss', 'Hiss (pssst)'], ['clap', 'Double clap'], ['tone', 'High tone, 18 kHz'], ['custom', 'Custom file']] },
    { k: 'volume', l: 'Sound volume', min: 0, max: 1, step: 0.05, f: v => Math.round(v * 100) + '%' },
    { k: 'soundMinDb', l: 'Sound only on loud yowling: raw level from', min: -90, max: -30, step: 1, f: v => v <= -90 ? 'any' : v + ' dB' },
    { k: 'needHits', l: 'Sound: how many YAMNet cat hits', min: 1, max: 10, step: 1, f: v => `${v}×` },
    { k: 'hitWin', l: '…within the last', min: 2, max: 20, step: 1, f: v => v + ' s' },
    { k: 'thr', l: 'Cat threshold', min: 0.2, max: 0.95, step: 0.05, f: v => v.toFixed(2) },
    { k: 'maxGain', l: 'Gain on quiet audio for YAMNet, up to', min: 0, max: 40, step: 5, f: v => v ? '+' + v + ' dB' : 'off' },
    { k: 'cooldown', l: 'Pause between sounds', min: 5, max: 60, step: 1, f: v => v + ' s' },
    { k: 'maxSounds', l: 'Sounds per episode, max', min: 1, max: 10, step: 1, f: v => v },
    { k: 'detector', l: 'Detector that starts a clip', opts: [['yamnet', 'YAMNet'], ['or', 'YAMNet or rule'], ['and', 'YAMNet and rule']] },
    { k: 'minDb', l: 'Min cat level to record', min: -90, max: -20, step: 1, f: v => v <= -90 ? 'off' : v + ' dB' },
    { k: 'saveMinHits', l: 'Save the clip if YAMNet heard the cat', min: 1, max: 6, step: 1, f: v => `${v}× or more (or a sound played)` },
    { k: 'pre', l: 'Record before the start', min: 1, max: 5, step: 0.5, f: v => v + ' s' },
    { k: 'minAfter', l: 'Record after the start, min', min: 3, max: 20, step: 1, f: v => v + ' s' },
    { k: 'tail', l: 'Keep recording after the last cat hit', min: 2, max: 10, step: 1, f: v => v + ' s' },
    { k: 'maxLen', l: 'Clip length, max', min: 15, max: 90, step: 5, f: v => v + ' s' },
    { k: 'saveCands', l: 'Candidates (doubtful sounds)', opts: [['no', 'Do not save'], ['yes', 'Save']] },
    { k: 'candMin', l: 'Candidate threshold', min: 0.05, max: 0.5, step: 0.05, f: v => v.toFixed(2) },
    { k: 'loudDb', l: 'Loud non-cat: above background by', min: 10, max: 40, step: 1, f: v => v + ' dB' },
  ];
  // keep only known keys with the right type
  const clean = o => {
    const out = {};
    for (const k in o || {}) if (k in DEF && typeof o[k] === typeof DEF[k]) out[k] = o[k];
    return out;
  };
  // draws the form into el; onChange(S) after every edit
  function render(el, S, onChange) {
    el.innerHTML = SPEC.map(s => s.opts
      ? `<label>${s.l}<select id="s_${s.k}">${s.opts.map(([v, t]) => `<option value="${v}"${S[s.k] === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label>`
      : `<label>${s.l}: <output id="o_${s.k}">${s.f(S[s.k])}</output><input type="range" id="s_${s.k}" min="${s.min}" max="${s.max}" step="${s.step}" value="${S[s.k]}"></label>`).join('');
    for (const s of SPEC) {
      document.getElementById('s_' + s.k).addEventListener('input', e => {
        S[s.k] = s.opts ? e.target.value : Number(e.target.value);
        if (!s.opts) document.getElementById('o_' + s.k).textContent = s.f(S[s.k]);
        onChange(S);
      });
    }
  }
  return { DEF, SPEC, clean, render };
})();
