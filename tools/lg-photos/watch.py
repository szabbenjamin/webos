"""Run under Homebrew Channel on the LG. No keyboard events are recorded."""
from __future__ import print_function
import glob
import json
import os
import select
import signal
import subprocess
import time

CURRENT = '/tmp/lg-photos/current'
STREMIO = 'tv.stremioorigin.app'
PIPELINES = 'com.webos.media/getActivePipelines'
SERVICES = {
    'power': 'com.webos.service.tvpower/power/getPowerState',
    'app': 'com.webos.applicationManager/getForegroundAppInfo',
    'media': 'com.webos.service.acb/getForegroundAppInfo',
}


def idle_app(states):
    if not all(states.get(k, {}).get('returnValue') is True for k in SERVICES):
        return None
    media = states['media']
    app = states['app'].get('appId')
    if (states['power'].get('state') != 'Active' or not app or
            app != media.get('appId') or app.startswith('com.webos.app.hdmi') or
            app == 'com.webos.app.livetv' or not isinstance(media.get('acbs'), list)):
        return None
    for player in media['acbs']:
        for key in ('playStateNow', 'playStateNext'):
            if player.get(key) not in ('paused', 'stopped', 'idle', 'unloaded'):
                return None
    # On webOS 4 ACB can stay paused throughout a playing Stremio film.
    if app == STREMIO:
        pipelines = states.get('pipelines')
        if not isinstance(pipelines, list):
            return None
        pending = set(player.get('pipelineId') for player in media['acbs'])
        for pipeline in pipelines:
            pid = pipeline.get('id')
            if ((pid and pid in pending) or STREMIO in
                    (pipeline.get('appId'), pipeline.get('currentAppId'))):
                if pipeline.get('mediaState') not in ('pause', 'stop'):
                    return None
                if pid:
                    pending.discard(pid)
        if pending:
            return None
    return app


def notification(line, subscribed):
    # Only the initial webOS 4 reply carries returnValue. Later ACB events
    # carry the complete player list without repeating the handshake.
    event = json.loads(line)
    if subscribed:
        event.setdefault('returnValue', True)
    if event.get('returnValue') is not True:
        raise RuntimeError('subscription refused')
    return event


class IdleTimer(object):
    app = None
    since = 0

    def ready(self, now, app, input_event=False):
        if not app or self.app != app or input_event:
            self.since = now
            self.app = app
        return bool(app) and now - self.since >= 120


def uptime():
    with open('/proc/uptime') as clock:
        return float(clock.read().split()[0])


def stop(child):
    if child and child.poll() is None:
        child.terminate()
        for unused in range(20):
            if child.poll() is not None:
                return
            time.sleep(.025)
        child.kill()
        child.wait()


def clear(destination=CURRENT):
    files = [destination, destination + '.part', destination + '.ack']
    for path in files + glob.glob(destination + '-[0-9]*'):
        if os.path.exists(path):
            os.unlink(path)


def query(service):
    # Keep stdin open until the reply. webOS 4 luna-send quits on EOF.
    process = subprocess.Popen(['luna-send', '-n', '1', '-w', '1500',
                                'luna://' + service, '{}'], stdin=subprocess.PIPE,
                               stdout=subprocess.PIPE, close_fds=True)
    try:
        return json.loads(process.stdout.read())
    finally:
        process.wait()


def snapshot():
    result = {key: query(service) for key, service in SERVICES.items()}
    if result['app'].get('appId') == STREMIO:
        result['pipelines'] = query(PIPELINES)
    return result


def watch():
    subscriptions, buffers, states = {}, {}, {}
    inputs = []
    worker = window = None
    timer = IdleTimer()
    try:
        for path in glob.glob('/dev/input/event*'):
            try:
                inputs.append(os.open(path, os.O_RDONLY | os.O_NONBLOCK))
            except OSError:
                continue
        if not inputs:
            raise RuntimeError('no input device')
        for key, service in SERVICES.items():
            process = subprocess.Popen(['luna-send', '-i', 'luna://' + service,
                                        '{"subscribe":true}'], stdin=subprocess.PIPE,
                                       stdout=subprocess.PIPE, close_fds=True)
            fd = process.stdout.fileno()
            subscriptions[fd] = (key, process)
            buffers[fd] = b''
        clear()
        pipeline_refresh = 0
        refresh = uptime() + 30
        print('Watching LG playback and remote')
        while True:
            readable = select.select(inputs + list(subscriptions), [], [], 1)[0]
            touched = False
            for fd in readable:
                chunk = os.read(fd, 8192)
                if not chunk:
                    raise RuntimeError('device or subscription lost')
                if fd in inputs:
                    touched = True
                    continue
                key = subscriptions[fd][0]
                buffers[fd] += chunk
                while b'\n' in buffers[fd]:
                    line, buffers[fd] = buffers[fd].split(b'\n', 1)
                    states[key] = notification(line, key in states)
                    if not idle_app(states):
                        touched = True
            now = uptime()
            if now >= refresh:
                states = snapshot()
                refresh = now + (5 if worker else 30)
                pipeline_refresh = now + 2
            elif states.get('app', {}).get('appId') != STREMIO:
                states.pop('pipelines', None)
            elif now >= pipeline_refresh or 'pipelines' not in states:
                states['pipelines'] = query(PIPELINES)
                pipeline_refresh = now + 2
            ready = timer.ready(now, idle_app(states), touched)
            if worker and (not ready or worker.poll() is not None or
                           (window and window.poll() is not None) or
                           now - last_update > 75):
                stop(window)
                stop(worker)
                window = worker = None
                clear()
                timer.ready(now, None)
                print('Slideshow stopped')
            elif ready and not worker:
                worker = subprocess.Popen(['python', '-u', 'photos.py', CURRENT], close_fds=True)
                last_update, stamp = now, None
                refresh = now
            elif worker and os.path.exists(CURRENT):
                modified = os.stat(CURRENT).st_mtime
                if stamp != modified:
                    stamp, last_update = modified, now
                if not window and idle_app(snapshot()) == timer.app:
                    window = subprocess.Popen(['qml-runner', '--main',
                                               'file://' + os.path.abspath('Photos.qml')],
                                              close_fds=True)
                    print('Slideshow started')
    finally:
        stop(window)
        stop(worker)
        clear()
        for key, process in subscriptions.values():
            stop(process)
        for fd in inputs:
            os.close(fd)


def exit_cleanly(*args):
    raise SystemExit()


if __name__ == '__main__':
    with open('/tmp/lg-photos/pid', 'w') as pid:
        pid.write(str(os.getpid()))
    signal.signal(signal.SIGTERM, exit_cleanly)
    while True:
        try:
            watch()
        except Exception as error:
            print('Retrying:', type(error).__name__)
            time.sleep(10)
