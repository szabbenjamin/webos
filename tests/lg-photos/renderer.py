"""Run from the installed lg-photos directory with webOS 4 Python.
Exercise the real Qt decoder, timers, geometry and dissolve without showing a window.
"""
from __future__ import print_function
import os
import shutil
import subprocess
import tempfile
import time

from photos import publish


def ppm(w, h, color):
    return ('P6\n%d %d\n255\n' % (w, h)).encode('ascii') + color * (w * h)


def test_renderer(directory):
    marker = os.path.join(directory, 'current')
    with open('Photos.qml') as source:
        qml = source.read()
    assert qml.count('viewer.visible = true') == 1
    qml = qml.replace('viewer.visible = true', 'viewer.visible = false')
    qml = qml.replace('hu.winben.photos', 'hu.winben.photos.test')
    qml = qml.replace('/tmp/lg-photos/current', marker)
    qml = qml.replace('17000', '3500').replace('19000', '5500')
    # Sample during the fade. Fail the acknowledgement if a border appears,
    # movement stalls or a new source resolves to the previous aspect ratio.
    qml = qml.replace('function acknowledge(number) {', '''
    property bool failed: false
    property int samples: 0
    property real firstX
    property real firstY
    Timer {
        interval: 100
        running: true
        repeat: true
        onTriggered: {
            if (viewer.front < 0) return
            var p = layers.itemAt(viewer.front)
            if (p.opacity <= 0 || p.opacity >= 1) return
            if (viewer.samples++ === 0) {
                viewer.firstX = p.x
                viewer.firstY = p.y
            }
            if (p.paintedWidth * p.scale < viewer.width + 2 * Math.abs(p.x) - 0.01 ||
                p.paintedHeight * p.scale < viewer.height + 2 * Math.abs(p.y) - 0.01 ||
                (viewer.sequence > 2 && layers.itemAt(1 - viewer.front).opacity !== 1))
                viewer.failed = true
        }
    }
    function acknowledge(number) {
        if (number > 0) {
            var p = layers.itemAt(front)
            if (failed || samples < 2 || (firstX === p.x && firstY === p.y) ||
                p.paintedWidth <= p.paintedHeight)
                number = -999
            samples = 0
        }
    ''')
    path = os.path.join(directory, 'Test.qml')
    with open(path, 'w') as stream:
        stream.write(qml)
    env = dict(os.environ, QT_QPA_PLATFORM='wayland-egl', QT_WAYLAND_SHELL_INTEGRATION='webos',
               XDG_RUNTIME_DIR='/tmp/xdg', APP_ID='hu.winben.photos.test')
    viewer = subprocess.Popen(['qml-runner', '--main', 'file://' + path], env=env)
    try:
        frames = [ppm(30, 60, b'ABC'), ppm(80, 60, b'ABC'), b'broken',
                  ppm(50, 50, b'GHI'), ppm(96, 54, b'DEF'),
                  ppm(40, 50, b'GHI'), ppm(90, 60, b'JKL')]
        for index, data in enumerate(frames, 1):
            publish(marker, index, data)
            for unused in range(100):
                assert viewer.poll() is None
                if os.path.exists(marker + '.ack'):
                    with open(marker + '.ack') as result:
                        value = result.read()
                    assert value != '-999', 'invalid geometry, motion or dissolve'
                    if value == str(index if index in (2, 5, 7) else -index):
                        break
                time.sleep(.1)
            else:
                raise AssertionError('no acknowledgement for frame %d' % index)
        print('Renderer OK: only landscapes shown, portrait, square and broken frames skipped')
    finally:
        if viewer.poll() is None:
            viewer.terminate()
        viewer.wait()


if __name__ == '__main__':
    folder = tempfile.mkdtemp()
    try:
        test_renderer(folder)
    finally:
        shutil.rmtree(folder)
