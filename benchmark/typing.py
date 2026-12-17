"""Time keys to updated Pi terminal bytes, without a desktop, network provider or real session."""
import argparse
import json
import math
import os
import pty
import select
import statistics
import subprocess
import tempfile
import termios
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def history(path, turns):
    stamp = '2026-01-01T00:00:00.000Z'
    entries = []

    def add(role, content, **fields):
        i = len(entries)
        msg = dict(role=role, content=content, timestamp=1767225600000 + i * 1000, **fields)
        entries.append(dict(type='message', id=f'{i+1:08x}', parentId=f'{i:08x}' if i else None,
                            timestamp=stamp, message=msg))

    def answer(block, reason):
        usage = dict(input=1000, output=500, cacheRead=0, cacheWrite=0, totalTokens=1500,
                     cost=dict(input=0, output=0, cacheRead=0, cacheWrite=0, total=0))
        add('assistant', [dict(type='thinking', thinking='Inspecting the layout.'), block],
            api='openai-completions', provider='fake', model='mock', usage=usage, stopReason=reason)

    for i in range(turns):
        add('user', f'Look for regressions in the layout for the report number {i}')
        tools = [('read', dict(path=f'src/render-{i}.ts')), ('bash', dict(command='git diff --check && git status --short')),
                 ('edit', dict(path='src/index.ts')), ('bash', dict(command='npm run check && npm test'))]
        for j, (name, args) in enumerate(tools):
            call = f'call_{i}_{j}'
            answer(dict(type='toolCall', id=call, name=name, arguments=args), 'toolUse')
            add('toolResult', [dict(type='text', text='Test result text.\n' * 52)], toolCallId=call,
                toolName=name, isError=False, details={'diff': '+1 return 2;\n-1 return 0;'} if name == 'edit' else {})
        answer(dict(type='text', text=f'Fixed `src/index.ts`.\n\n**Checks**: 32 passed. BenchEnd{i}'), 'stop')
    header = dict(type='session', version=3, id=str(uuid.uuid4()), timestamp=stamp, cwd=str(path.parent))
    path.write_text(''.join(json.dumps(entry) + '\n' for entry in [header, *entries]))


class Stream(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        self.rfile.read(int(self.headers['Content-Length']))
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        for i in range(1500):
            text = 'StreamingNow. ' if not i else ('More `details`. ' if i % 9 == 0 else 'New text. ')
            delta = dict(role='assistant', content=text + ('\n\n' if i % 10 == 0 else ''))
            chunk = dict(id='local', object='chat.completion.chunk', created=0, model='mock',
                         choices=[dict(index=0, delta=delta, finish_reason=None)])
            try:
                self.wfile.write(f'data: {json.dumps(chunk)}\n\n'.encode())
            except ConnectionError:
                return
            time.sleep(.012)


def measure(root, port, args):
    agent = root / 'agent'
    agent.mkdir()
    for resource in ['extensions', 'agents', 'themes', 'rules', 'shortcuts.json', 'keybindings.json']:
        (agent / resource).symlink_to(ROOT / resource)
    model = dict(id='mock', name='Mock', contextWindow=10000000, maxTokens=16000)
    fake = dict(baseUrl=f'http://127.0.0.1:{port}/v1', api='openai-completions', apiKey='test', models=[model])
    (agent / 'models.json').write_text(json.dumps(dict(providers=dict(fake=fake))))
    settings = json.loads((ROOT / 'settings.json').read_text())
    settings.update(defaultProvider='fake', defaultModel='mock')
    (agent / 'settings.json').write_text(json.dumps(settings))
    session = root / 'session.jsonl'
    history(session, args.turns)
    env = dict(HOME=str(root), PATH=os.environ['PATH'], TERM='xterm-256color', COLORTERM='truecolor',
               PI_CODING_AGENT_DIR=str(agent), PI_OFFLINE='1')
    if args.chat:
        env.update(PI_CHAT_PROJECT='benchmark', PI_CHAT_PROJECT_TITLE='Bench chat')
        (agent / 'chats').mkdir()
        with (agent / 'chats' / '--benchmark--.jsonl').open('w') as log:
            for i in range(args.chat):
                print(json.dumps(dict(type='message', id=i+1, at=1767225600000 + i*1000, by=f'worker{i%4}',
                                      text=f'Update {i}: finished work on `main.ts`. **Checks:** 32 passed.')), file=log)
    master, slave = pty.openpty()
    termios.tcsetwinsize(slave, (42, 132))
    proc = subprocess.Popen(['pi', '--offline', '--session', session, '--tui-mode', 'fullscreen', '--model', 'fake/mock'],
                            cwd=root, env=env, stdin=slave, stdout=slave, stderr=slave, start_new_session=True)
    os.close(slave)

    def until(marker):
        deadline = time.monotonic() + 10
        data = b''
        while marker not in data:
            if not select.select([master], [], [], max(0, deadline - time.monotonic()))[0]:
                raise TimeoutError(f'Missing {marker!r}: {data[-200:]!r}')
            data += os.read(master, 65536)
        return data

    def keys(label):
        # Match the whole draft, not just the next letter (also present in unrelated redraws).
        draft = label.encode()
        os.write(master, draft)
        until(draft)
        times = []
        for key in b'jklmnopqrstuvwx' * 4:
            time.sleep(.043)
            draft += bytes([key])
            start = time.monotonic()
            os.write(master, draft[-1:])
            until(draft)
            times.append((time.monotonic() - start) * 1000)
        p95 = sorted(times)[math.ceil(.95 * len(times)) - 1]
        print(f'{args.turns * 4} tools, {label}: median {statistics.median(times):.2f}, p95 {p95:.2f}, max {max(times):.2f} ms')

    try:
        until(f'BenchEnd{args.turns-1}'.encode())
        time.sleep(.3)
        if args.expand:
            os.write(master, b'\x0f')
            until(b'Test result text.')
        if args.stream or not args.chat:
            os.write(master, b'i')
            until(b' INSERT ')
        if args.stream:
            os.write(master, b'lookup\r')
            until(b'StreamingNow')
        if args.chat:
            os.write(master, b'\x1bc')  # Alt+C, then enter #main and switch to insert mode
            screen = until(b'Message #main')
            assert f'Update {args.chat-1}:'.encode() in screen, 'missing chat history'
            os.write(master, b'\r')
            until(b' NORMAL ')
            os.write(master, b'i')
            until(b' INSERT ')
        label = 'streaming' if args.stream else 'idle'
        keys(f'chat{args.chat}-{label}' if args.chat else label)
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        os.close(master)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--turns', type=int, default=80, help='synthetic user turns, four tool calls each')
    parser.add_argument('--stream', action='store_true', help='type during a local simulated model reply')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--chat', type=int, help='type inside /chat with this many posts instead')
    mode.add_argument('--expand', action='store_true', help='open all results with Ctrl+O')
    args = parser.parse_args()
    if args.turns < 1 or (args.chat is not None and args.chat < 1):
        parser.error('turn and chat counts must be positive')
    with tempfile.TemporaryDirectory() as tmp, ThreadingHTTPServer(('127.0.0.1', 0), Stream) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            measure(Path(tmp), server.server_port, args)
        finally:
            server.shutdown()
