"""Capture the installed editor using its real share-link and run flows on a simulator."""
import base64
import json
import os
import shutil
import subprocess
import sys
import time
import zlib
from pathlib import Path

sim = ['xcrun', 'simctl']
temp = Path(os.environ['RUNNER_TEMP'])
ids = temp / 'warsha-simulators.json'

def devices():
    data = json.loads(subprocess.check_output(sim + ['list', 'devices', 'available', '-j']))
    for runtime in sorted(data['devices'], reverse=True):
        if 'SimRuntime.iOS-' not in runtime:
            continue
        pool = data['devices'][runtime]
        phone = next((d for name in ('iPhone 18 Pro', 'iPhone 17 Pro', 'iPhone 16 Pro', 'iPhone 15 Pro') for d in pool if d['name'] == name), None)
        pad = next((d for d in pool if 'iPad' in d['name'] and '13-inch' in d['name']), None)
        if phone and pad:
            return {'iPhone': phone['udid'], 'iPad': pad['udid']}
    raise RuntimeError('No installed runtime with both required screenshot sizes')

if sys.argv[1] == 'boot':
    chosen = devices()
    ids.write_text(json.dumps(chosen))
    subprocess.run(sim + ['boot', chosen['iPhone']], check=True)
    sys.exit(0)

app = temp / 'warsha-sim-dd/Build/Products/Debug-iphonesimulator/App.app'
# Drive only the simulator copy. No test HTML or fixtures are copied into the distribution archive.
source = 'scores = [85, 92, 96]\n\naverage = sum(scores) / len(scores)\nprint(f"Average: {average:.1f}")\nprint(f"Best score: {max(scores)}")'
payload = json.dumps(dict(v=1,n='درجات الطلاب',e='main.py',f=[['main.py', source]],d=[]),ensure_ascii=False).encode()
compressor = zlib.compressobj(wbits=-15)
share = base64.urlsafe_b64encode(compressor.compress(payload) + compressor.flush()).decode().rstrip('=')
driver = """<script>
if (!location.hash && location.pathname === '/') history.replaceState(null,'','/ar/#share=SHARE');
const qaTimer=setInterval(()=>{
  const editor=document.querySelector('.cm-content');
  const run=[...document.querySelectorAll('button')].find(b=>/^(تشغيل|Run) .*main\\.py/.test(b.ariaLabel||''));
  if(editor?.textContent.includes('scores') && run && !run.disabled){
    clearInterval(qaTimer); run.click();
  }
},250);
const qaReady=setInterval(()=>{
  if([...document.querySelectorAll('.console-row')].some(r=>r.textContent.includes('Best score: 96'))){
    clearInterval(qaReady);
    fetch('http://localhost:18474/ready',{mode:'no-cors'}).catch(()=>{});
  }
},350);
</script>""".replace('SHARE',share)
index = app / 'public/index.html'
index.write_text(index.read_text().replace('<head>', '<head>'+driver, 1))
import http.server
import threading
ready = threading.Event()
class Result(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path=='/ready': ready.set()
        self.send_response(204); self.send_header('Access-Control-Allow-Origin','*')
        self.send_header('Cross-Origin-Resource-Policy','cross-origin'); self.end_headers()
    def log_message(self,*_): pass

server = http.server.ThreadingHTTPServer(('127.0.0.1',18474), Result)
threading.Thread(target=server.serve_forever,daemon=True).start()
selected = json.loads(ids.read_text())
for kind, udid in selected.items():
    if kind == 'iPad':
        subprocess.run(sim + ['boot', udid], check=True)
    subprocess.run(sim + ['bootstatus',udid,'-b'], check=True)
    subprocess.run(sim + ['status_bar',udid,'override','--time','9:41','--batteryState','charged','--batteryLevel','100'], check=False)
    subprocess.run(sim + ['install',udid,str(app)],check=True)
    ready.clear()
    subprocess.run(sim + ['launch',udid,'sa.sb.warsha','-AppleLanguages','(ar)','-AppleLocale','ar_SA'],check=True)
    ok = ready.wait(timeout=50)
    print(f'{kind} Python output verified: {ok}',flush=True)
    try:
        if not ok:
            raise RuntimeError(f'{kind} did not produce expected Python output')
        image = temp / 'warsha-delivery' / f'{kind}-python.png'
        subprocess.run(sim + ['io', udid, 'screenshot', str(image)], check=True)
    finally:
        subprocess.run(sim + ['shutdown', udid], check=False)
