'use strict';
const assert = require('node:assert/strict');
const { execFile, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { promisify } = require('node:util');
const profile = require('../../tools/dispatcharr-tv/proxy/timeshift-profile.json');

test('Dispatcharr reads the first picture seen on the LG even after three more segments arrive', async t => {
  // The LG opened segment 11 (44 seconds into a 15-segment window).
  // Twelve seconds later the old -2 setting would start at segment 16.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iptv-start-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i',
    'testsrc2=size=128x72:rate=5', '-t', '60', '-c:v', 'libx264', '-preset', 'ultrafast',
    '-g', '20', '-sc_threshold', '0', '-start_number', '3', '-hls_time', '4',
    '-hls_list_size', '15', '-hls_flags', 'omit_endlist', '-hls_segment_filename', '%d.ts',
    'live.m3u8'], { cwd: dir });
  const seen = [];
  const server = http.createServer((req, res) => {
    if (/^\/\d+\.ts$/.test(req.url)) seen.push(req.url);
    else if (req.url !== '/live.m3u8') return res.writeHead(404).end();
    fs.createReadStream(path.join(dir, req.url)).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port + '/live.m3u8';
  const args = profile.parameters.replace('{streamUrl}', url).split(' ');
  args.splice(args.indexOf('-sn'), 0, '-t', '10');
  const { stdout } = await promisify(execFile)(profile.command, args, { encoding: 'buffer', timeout: 8000 });
  assert.ok(stdout.length);
  assert.deepEqual(seen.slice(0, 2), ['/10.ts', '/11.ts']);
});
