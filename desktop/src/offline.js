// Offline screen. The app checks the connection by itself (5 s, 10 s, 20 s, then every 30 s) and
// returns to the page the user was on as soon as the system answers. "Try again now" goes back at
// once; if the system is still out of reach this screen simply appears again.
'use strict';
const q = new URLSearchParams(location.search);
const back = q.get('url');
const button = document.getElementById('retry');
document.getElementById('status').textContent = 'The app keeps trying and will continue by itself when the connection returns.';
if (q.get('reason')) document.getElementById('detail').textContent = 'Details: ' + q.get('reason');

function goBack() {
  if (!back) return;
  button.disabled = true;
  document.getElementById('status').textContent = 'Connecting…';
  location.href = back;
}
button.addEventListener('click', goBack);
window.addEventListener('online', goBack);
