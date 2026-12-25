import os
import sys
import unittest

sys.path.insert(0, os.path.abspath('tools/lg-photos'))
from photos import children, NoRedirect
from watch import idle_app, IdleTimer, notification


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

    def test_followup_without_handshake(self):
        message = b'{"appId":"youtube","acbs":[{"playStateNow":"playing"}]}'
        self.states['media'] = notification(message, True)
        self.assertIsNone(idle_app(self.states))
        with self.assertRaises(RuntimeError):
            notification(message, False)
        with self.assertRaises(RuntimeError):
            notification(b'{"returnValue":false}', True)

    def test_dav_scope(self):
        base = 'https://test.invalid/My%20photos/'
        hrefs = ['a.JPG', 'a.JPG', 'd%20e.jpeg', 'p.png', 'v.mp4', 'dir/a.jpg',
                 '../outside.jpg', 'https://bad.invalid/My%20photos/a.jpg',
                 '%2e%2e%2fother.jpg', 'x.jpg?query', '/My%20photos/']
        xml = '<multistatus xmlns="DAV:">' + ''.join(
            '<response><href>%s</href></response>' % h for h in hrefs) + '</multistatus>'
        self.assertEqual(children(base, xml.encode()), [base + name for name in
                                                         ('a.JPG', 'd%20e.jpeg', 'p.png')])
        self.assertIsNone(NoRedirect().redirect_request(None))
        with self.assertRaises(ValueError):
            children(base, b'<!DOCTYPE x><x/>')


if __name__ == '__main__':
    unittest.main()
