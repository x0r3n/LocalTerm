'use strict';
// Consume these keys before Electron can reload or zoom the whole window.
function installAppShortcuts(webContents, platform = process.platform) {
  webContents.on('before-input-event', (event, input) => {
    const primary = platform === 'darwin' ? input.meta && !input.control : input.control && !input.meta;
    if (input.type !== 'keyDown' || !primary || input.alt) return;
    const key = String(input.key).toLowerCase();
    if (key === 'r' && !input.shift) {
      event.preventDefault();
      if (!input.isAutoRepeat) webContents.send('session:return');
      return;
    }
    const zoom = key === '+' || key === '=' ? 'in'
      : !input.shift && key === '-' ? 'out'
      : !input.shift && key === '0' ? 'reset' : null;
    if (!zoom) return;
    event.preventDefault();
    webContents.send('terminal:zoom', zoom);
  });
}
module.exports = { installAppShortcuts };
