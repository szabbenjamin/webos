import io
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
import sys
import unittest

sys.path.insert(0, os.path.abspath('tools/lg-photos'))
from photos import children, feed, NoRedirect, wait_for_display
from watch import clear, idle_app, IdleTimer, notification, snapshot, STREMIO, PIPELINES


class PhotoTest(unittest.TestCase):
    def setUp(self):
        self.player = dict(playStateNow='paused', playStateNext='paused')
        self.states = dict(power=dict(returnValue=True, state='Active'),
                           app=dict(returnValue=True, appId='youtube'),
                           media=dict(returnValue=True, appId='youtube', acbs=[self.player]))

    def test_idle_deadline_and_remote(self):
        timer = IdleTimer()
        app = idle_app(self.states)
        self.assertEqual('youtube', app)
        self.assertFalse(timer.ready(1000, app))
        self.assertFalse(timer.ready(1119.99, app))
        self.assertTrue(timer.ready(1120, app))
        self.assertFalse(timer.ready(1121, app, True))
        self.assertFalse(timer.ready(1240, app))
        self.assertTrue(timer.ready(1241, app))
        self.assertFalse(timer.ready(1242, 'other'))

    def test_resume_and_pause(self):
        timer = IdleTimer()
        timer.ready(0, 'youtube')
        for key in self.player:
            self.player[key] = 'playing'
            self.assertFalse(timer.ready(121, idle_app(self.states)))
            self.player[key] = 'paused'
        self.assertFalse(timer.ready(150, idle_app(self.states)))
        self.assertTrue(timer.ready(270, idle_app(self.states)))

    def test_no_player_and_uncertain_states(self):
        media = self.states['media']
        media['acbs'] = []
        self.assertEqual(idle_app(self.states), 'youtube')
        for players in (None, [{}], [self.player, dict(playStateNext='playing')]):
            media['acbs'] = players
            self.assertIsNone(idle_app(self.states))
        media['acbs'] = []
        self.states['power']['state'] = 'Standby'
        self.assertIsNone(idle_app(self.states))
        self.states['power']['state'] = 'Active'
        media['appId'] = 'another'
        self.assertIsNone(idle_app(self.states))
        for app in ('com.webos.app.hdmi1', 'com.webos.app.livetv'):
            media['appId'] = self.states['app']['appId'] = app
            self.assertIsNone(idle_app(self.states))
        self.assertIsNone(idle_app({}))

    def test_stremio_play_overrides_stale_acb_pause(self):
        self.states['app']['appId'] = self.states['media']['appId'] = STREMIO
        self.player['pipelineId'] = 'film'
        pipeline = dict(id='film', mediaState='play')
        timer = IdleTimer()
        with patch('watch.query', side_effect=[self.states['power'], self.states['app'],
                                               self.states['media'], [pipeline]]) as query:
            states = snapshot()
            query.assert_called_with(PIPELINES)
        for now in (0, 120, 240):
            self.assertIsNone(idle_app(states))
            self.assertFalse(timer.ready(now, idle_app(states)))
        pipeline['mediaState'] = 'pause'
        self.assertFalse(timer.ready(241, idle_app(states)))
        self.assertTrue(timer.ready(361, idle_app(states)))
        pipeline['mediaState'] = 'play'
        self.assertFalse(timer.ready(362, idle_app(states)))

    def test_stremio_requires_known_idle_pipelines(self):
        self.states['app']['appId'] = self.states['media']['appId'] = STREMIO
        self.player['pipelineId'] = 'film'
        for pipelines in (None, {}, [], [dict(id='film', mediaState='loading')]):
            self.states['pipelines'] = pipelines
            self.assertIsNone(idle_app(self.states))
        self.states['media']['acbs'] = []
        self.states['pipelines'] = [dict(appId='other', mediaState='play')]
        self.assertEqual(idle_app(self.states), STREMIO)
        for key in ('appId', 'currentAppId'):
            self.states['pipelines'] = [{key: STREMIO, 'mediaState': 'play'}]
            self.assertIsNone(idle_app(self.states))

    def test_followup_without_handshake(self):
        message = b'{"appId":"youtube","acbs":[{"playStateNow":"playing"}]}'
        self.states['media'] = notification(message, True)
        self.assertIsNone(idle_app(self.states))
        with self.assertRaises(RuntimeError):
            notification(message, False)
        with self.assertRaises(RuntimeError):
            notification(b'{"returnValue":false}', True)

    def test_handoff_only_accepts_current_number(self):
        with TemporaryDirectory() as folder:
            marker = Path(folder, 'current.ack')
            marker.write_text('1')
            with patch('photos.time.sleep', side_effect=lambda _: marker.write_text('2')) as sleep:
                self.assertTrue(wait_for_display(str(Path(folder, 'current')), 2))
                sleep.assert_called_once()
            marker.write_text('-3')
            self.assertFalse(wait_for_display(str(Path(folder, 'current')), 3))

    def test_unique_files_preload_and_recovery(self):
        class EndOfShow(Exception):
            pass

        config = dict(url='https://test.invalid/', username='test', password='test')
        listing = b'<multistatus xmlns="DAV:">' + b''.join(
            b'<response><href>%s.jpg</href></response>' % name
            for name in (b'a', b'b', b'c')) + b'</multistatus>'

        def fetch(request, timeout):
            if request.get_method() == 'PROPFIND':
                return io.BytesIO(listing)
            return io.BytesIO(b'\xff\xd8\xff' + request.full_url[-5:].encode())

        with TemporaryDirectory() as folder:
            marker = Path(folder, 'current')
            frames = []

            def display(destination, sequence):
                self.assertEqual(marker.read_text(), str(sequence))
                frame = Path(destination + '-' + str(sequence))
                frames.append(frame.read_bytes()[3:])
                if sequence == 2:
                    return False  # Decode failed. The first photo must survive.
                if sequence == 3:
                    self.assertTrue(Path(folder, 'current-1').exists())
                    self.assertFalse(Path(folder, 'current-2').exists())
                if sequence == 4:
                    self.assertFalse(Path(folder, 'current-1').exists())
                    self.assertTrue(Path(folder, 'current-3').exists())
                if sequence == 5:
                    raise EndOfShow()
                return True

            with patch('photos.build_opener') as opener, patch('photos.time.sleep'), \
                    patch('photos.random.shuffle', side_effect=lambda items: items.reverse()), \
                    patch('photos.wait_for_display', side_effect=display):
                opener.return_value.open.side_effect = fetch
                with self.assertRaises(EndOfShow):
                    feed(config, str(marker))
            self.assertEqual(frames[:3], [b'c.jpg', b'b.jpg', b'a.jpg'])
            self.assertEqual(frames[3:], [b'c.jpg', b'a.jpg'])  # Rejected b.jpg stays out of the rotation.
            Path(folder, 'current.ack').touch()
            Path(folder, 'current.part').touch()
            Path(folder, 'watch.log').touch()
            clear(str(marker))
            self.assertEqual(sorted(os.listdir(folder)), ['current.seen', 'watch.log'])

    def test_no_landscapes_ends_feed(self):
        config = dict(url='https://test.invalid/', username='test', password='test')
        listing = b'<multistatus xmlns="DAV:"><response><href>a.png</href></response></multistatus>'
        with TemporaryDirectory() as folder, patch('photos.build_opener') as opener, \
                patch('photos.wait_for_display', return_value=False) as display:
            opener.return_value.open.side_effect = [io.BytesIO(listing), io.BytesIO(b'\x89PNG\r\n\x1a\n')]
            marker = str(Path(folder, 'current'))
            feed(config, marker)
            display.assert_called_once_with(marker, 1)
            self.assertFalse(Path(folder, 'current-1').exists())

    def test_recursive_cycle_survives_restart(self):
        base = 'https://test.invalid/photos/'
        config = dict(url=base, username='test', password='test')
        sub = 'ny%C3%A1r/'
        collection = '<propstat><prop><resourcetype><collection/></resourcetype></prop></propstat>'
        listings = {
            '': [('a.jpg', ''), ('b.jpg', ''), ('nyár', collection), (sub, ''), ('broken/', ''),
                 ('%2e%2e/', ''), ('https://bad.invalid/photos/x/', '')],
            sub: [('/photos/' + sub, ''), ('nested/', ''), ('a.jpg', '')],
            sub + 'nested/': [('c.png', '')],
        }
        visits, downloads = [], []

        def fetch(request, timeout):
            self.assertTrue(request.full_url.startswith(base))
            path = request.full_url[len(base):]
            if request.get_method() == 'PROPFIND':
                visits.append(path)
                self.assertEqual(request.get_header('Depth'), '1')
                if path == 'broken/':
                    raise IOError()
                entries = ''.join('<response><href>%s</href>%s</response>' % item
                                  for item in listings[path])
                return io.BytesIO(('<multistatus xmlns="DAV:">' + entries + '</multistatus>').encode())
            downloads.append(path)
            return io.BytesIO(b'\xff\xd8\xff')

        with TemporaryDirectory() as folder, patch('photos.build_opener') as opener, \
                patch('photos.random.shuffle'), patch('photos.wait_for_display') as display:
            opener.return_value.open.side_effect = fetch
            marker = str(Path(folder, 'current'))
            display.side_effect = [True, False, InterruptedError, True, True, InterruptedError]
            for _ in range(2):
                with self.assertRaises(InterruptedError):
                    feed(config, marker)
                clear(marker)
            self.assertCountEqual(visits, ['', 'broken/', sub, sub + 'nested/'] * 2)
            self.assertEqual(downloads, ['a.jpg', 'b.jpg', sub + 'a.jpg', sub + 'a.jpg',
                                         sub + 'nested/c.png', 'a.jpg'])

    def test_dav_scope(self):
        base = 'https://test.invalid/My%20photos/'
        hrefs = ['a.JPG', 'a.JPG', 'd%20e.jpeg', 'p.png', 'v.mp4', 'dir/a.jpg',
                 '../outside.jpg', 'https://bad.invalid/My%20photos/a.jpg',
                 '%2e%2e%2fother.jpg', 'x.jpg?query', '/My%20photos/']
        xml = '<multistatus xmlns="DAV:">' + ''.join(
            '<response><href>%s</href></response>' % h for h in hrefs) + '</multistatus>'
        self.assertEqual(children(base, xml.encode()), ([base + name for name in
                                                         ('a.JPG', 'd%20e.jpeg', 'p.png')], []))
        self.assertIsNone(NoRedirect().redirect_request(None))
        with self.assertRaises(ValueError):
            children(base, b'<!DOCTYPE x><x/>')


if __name__ == '__main__':
    unittest.main()
