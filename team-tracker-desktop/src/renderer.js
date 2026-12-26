const $ = id => document.getElementById(id);
let current = {};
function render(s) {
  current = s;
  $('login').hidden = !!s.user;
  $('main').hidden = !s.user;
  $('who').textContent = s.user ? `Signed in as ${s.user.name || s.user.email}` : '';
  $('toggle').textContent = s.tracking ? 'Stop work' : 'Start work';
  $('toggle').className = s.tracking ? 'stop' : '';
  $('message').textContent = s.message + (s.pending ? ` (${s.pending} waiting to upload)` : '');
  tick();
}
function tick() {
  const sec = current.tracking ? Math.floor((Date.now() - Date.parse(current.startedAt)) / 1000) : 0;
  $('time').textContent = [sec / 3600, (sec / 60) % 60, sec % 60].map(n => String(Math.floor(n)).padStart(2, '0')).join(':');
}
$('login').addEventListener('submit', async e => {
  e.preventDefault();
  await window.tracker.login($('email').value.trim(), $('password').value);
  $('password').value = '';
});
$('toggle').addEventListener('click', () => current.tracking ? window.tracker.stop() : window.tracker.start());
$('logout').addEventListener('click', () => window.tracker.logout());
window.tracker.onState(render);
window.tracker.get().then(render);
setInterval(tick, 1000);
