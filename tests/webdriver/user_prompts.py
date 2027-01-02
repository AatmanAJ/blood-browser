"""Classic user prompts: python3 tests/webdriver/user_prompts.py ./out/blood-browser"""
from http.client import HTTPConnection
import json
from pathlib import Path
import subprocess
import sys
from urllib.parse import quote


def command(method, path, data=None, status=200):
    http = HTTPConnection('127.0.0.1', port, timeout=5)
    try:
        body = json.dumps(data) if data is not None else None
        http.request(method, path, body, {'Content-Type': 'application/json'})
        reply = http.getresponse()
        value = json.loads(reply.read())['value']
        assert reply.status == status, (method, path, reply.status, value)
        return value
    finally:
        http.close()


def script(session, code, *args):
    return command('POST', session + '/execute/sync', dict(script=code, args=args))


def check(session, behavior, kind, endpoint):
    normal = command('POST', session + '/window/rect', dict(width=800, height=600))
    assert script(session, 'return document.fullscreenElement === null')
    source = script(session, 'return document.documentElement.outerHTML')
    message = 'cheese "and" crackers\n' + kind
    script(session, f'window.answer = "pending"; window.answer = {kind}(arguments[0])', message)
    assert command('GET', session + '/alert/text') == message

    success = behavior in ('accept', 'dismiss')
    status = 200 if success else 500
    if endpoint == 'source':
        value = command('GET', session + '/source', status=status)
    else:
        value = command('POST', session + '/window/fullscreen', {}, status=status)
    if not success:
        assert value['error'] == 'unexpected alert open' and value['data']['text'] == message, value
    if behavior == 'ignore':
        assert command('GET', session + '/alert/text') == message
        command('POST', session + '/alert/dismiss', {})
    assert command('GET', session + '/alert/text', status=404)['error'] == 'no such alert'
    accepted = behavior in ('accept', 'accept and notify')
    expected = {'alert': None, 'confirm': accepted, 'prompt': '' if accepted else None}
    answer = script(session, 'return window.answer')
    assert type(answer) is type(expected[kind]) and answer == expected[kind], (answer, expected[kind])

    rect = command('GET', session + '/window/rect')
    if success and endpoint == 'fullscreen':
        assert value == rect and rect != normal, (value, rect, normal)
        assert script(session, 'return document.webkitIsFullScreen && '
                               'document.fullscreenElement === document.documentElement'), 'not fullscreen'
        command('POST', session + '/frame', dict(id=0))
        try:
            assert script(session, 'return document.fullscreenElement === null'), 'child is fullscreen'
        finally:
            command('POST', session + '/frame', dict(id=None))
    else:
        assert rect == normal and script(session, 'return document.fullscreenElement === null')
        if success:
            assert value == source, (value, source)


def run():
    page = 'data:text/html,' + quote('<!doctype html><!--outside--><iframe srcdoc="inside"></iframe>')
    failures = []
    print('behavior              source  fullscreen  (alert, confirm, prompt)')
    for behavior in ('accept', 'dismiss', 'ignore', 'accept and notify', 'dismiss and notify', 'default'):
        caps = {} if behavior == 'default' else {'unhandledPromptBehavior': behavior}
        info = command('POST', '/session', dict(capabilities=dict(alwaysMatch=caps)))
        session = '/session/' + info['sessionId']
        try:
            command('POST', session + '/url', dict(url=page))
            row = []
            for endpoint in ('source', 'fullscreen'):
                results = ''
                for kind in ('alert', 'confirm', 'prompt'):
                    try:
                        check(session, behavior, kind, endpoint)
                        results += '.'
                    except AssertionError as error:
                        failures.append((behavior, endpoint, kind, str(error)))
                        results += 'F'
                row.append(results)
            print(f'{behavior:21} {row[0]:7} {row[1]}')
        finally:
            command('DELETE', session)
    for failure in failures:
        print(*failure)
    assert not failures, f'{len(failures)} of 36 user prompt cases failed'
    print('36 user prompt cases passed')


service = subprocess.Popen([str(Path(sys.argv[1]).resolve()), '--verbose', '--port=0'],
                           stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
try:
    line = next(line for line in service.stderr if 'WebDriver listening on ' in line)
    port = int(line.rsplit(':', 1)[-1])
    run()
finally:
    service.terminate()
    service.wait(timeout=5)
