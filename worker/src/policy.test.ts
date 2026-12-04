import { describe, expect, test } from 'bun:test';
import { checkUrl } from './policy';

const WORKER_HOST = 'clausewise-fetch.lawjaylee1.workers.dev';

const allowed = [
  'https://example.com/post',
  'http://example.com/',
  'https://blog.example.co.uk:443/a?b=c#d',
  'http://example.com:80/',
  'https://example.com:80/',
  'https://EXAMPLE.com./post',
  'http://93.184.216.34/',
  'http://8.8.8.8/',
  'http://[2606:4700:4700::1111]/',
  'http://[2001:4860:4860::8888]/',
  'https://localhost.example.com/',
  'https://other.workers.dev/',
  'http://172.15.255.255/',
  'http://172.32.0.1/',
  'http://100.63.255.255/',
  'http://100.128.0.1/'
];

const blocked = [
  'ftp://example.com/file',
  'file:///etc/passwd',
  'javascript:alert(1)',
  'data:text/html,hi',
  'not a url',
  '/relative/path',
  'http://user:pw@example.com/',
  'http://user@example.com/',
  'http://example.com:8080/',
  'https://example.com:8443/',
  'http://localhost/',
  'http://LOCALHOST./',
  'http://foo.localhost/',
  'http://printer.local/',
  'http://metadata.google.internal/',
  'http://router.home.arpa/',
  'http://intranet/',
  'http://localhost../',
  'http://foo.localhost../',
  'http://intranet../',
  'http://127.0.0.1../',
  'http://127.0.0.1/',
  'http://127.1/',
  'http://0x7f.1/',
  'http://0177.0.0.1/',
  'http://2130706433/',
  'http://0/',
  'http://0.0.0.0/',
  'http://10.1.2.3/',
  'http://172.16.0.1/',
  'http://172.31.255.255/',
  'http://192.168.1.1/',
  'http://100.64.0.1/',
  'http://169.254.169.254/',
  'http://192.0.0.1/',
  'http://192.0.2.1/',
  'http://198.18.0.1/',
  'http://192.88.99.1/',
  'http://198.51.100.1/',
  'http://203.0.113.1/',
  'http://224.0.0.1/',
  'http://255.255.255.255/',
  'http://[::]/',
  'http://[::1]/',
  'http://[::ffff:127.0.0.1]/',
  'http://[::ffff:7f00:1]/',
  'http://[::ffff:a9fe:a9fe]/',
  'http://[::127.0.0.1]/',
  'http://[64:ff9b::a00:1]/',
  'http://[64:ff9b:1::a00:1]/',
  'http://[2001:0:4136:e378:8000:63bf:3fff:fdd2]/',
  'http://[::ffff:0:7f00:1]/',
  'http://[100::1]/',
  'http://[2001:db8::1]/',
  'http://[2002::1]/',
  'http://[3fff::1]/',
  'http://[fc00::1]/',
  'http://[fd12:3456::1]/',
  'http://[fe80::1]/',
  'http://[fec0::1]/',
  'http://[ff02::1]/',
  `https://${WORKER_HOST}/?url=x`,
  `https://${WORKER_HOST.toUpperCase()}./`,
  `https://${WORKER_HOST}../`
];

describe('checkUrl', () => {
  test.each(allowed)('allows %s', (url) => {
    expect(checkUrl(url, WORKER_HOST)).toMatchObject({ ok: true });
  });

  test.each(blocked)('blocks %s', (url) => {
    expect(checkUrl(url, WORKER_HOST)).toMatchObject({ ok: false });
  });
});
