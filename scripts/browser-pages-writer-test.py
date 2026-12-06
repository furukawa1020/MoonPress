"""Exercise the public Pages editor and reader in an actual browser."""

import json
import runpy
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

helpers = runpy.run_path('scripts/browser-test.py', run_name='browser_helpers')
port, driver_port = helpers['port_pair'](), helpers['port_pair']()
with tempfile.TemporaryDirectory() as directory:
    root = Path(directory)
    shutil.copytree(sys.argv[1], root / 'MoonPress')
    downloads = root / 'downloads'
    downloads.mkdir()
    server = subprocess.Popen(
        [sys.executable, '-m', 'http.server', str(port), '--bind', '127.0.0.1', '--directory', str(root)],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    driver = subprocess.Popen(
        [helpers['DRIVER'], f'--port={driver_port}', '--allowed-ips=127.0.0.1'],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    browser = None
    reader = None
    try:
        base = f'http://127.0.0.1:{port}/MoonPress/'
        wait = helpers['wait_until']
        wait(lambda: helpers['HTTP'].open(f'http://127.0.0.1:{driver_port}/status', timeout=1).status == 200)
        browser = helpers['Browser'](driver_port, downloads, root / 'profile', javascript=True)

        def click(selector):
            element = browser.element(selector)
            browser.call('POST', '/execute/sync', {'script': 'arguments[0].scrollIntoView({block:"center"})', 'args': [{'element-6066-11e4-a52e-4f735466cecf': element}]})
            result = browser.call('POST', f'/element/{element}/click', {})
            try:
                message = browser.call('GET', '/alert/text')
                if '件（投稿' in message:
                    browser.call('POST', '/alert/accept', {})
            except RuntimeError as error:
                if 'no such alert' not in str(error): raise
            return result

        def evaluate(source):
            return browser.call('POST', '/execute/sync', {'script': source, 'args': []})

        browser.go(base + 'manage.html')
        click('#new a.primary')
        wait(lambda: browser.call('GET', '/url') == base + 'write.html')
        wait(lambda: evaluate('return !document.querySelector("#workspace").hidden'))
        browser.fill('#title', '最初の原稿')
        browser.fill('#body [contenteditable]', '月の文章', clear=False)
        evaluate('window.getSelection().selectAllChildren(document.querySelector("#body [contenteditable]")); document.dispatchEvent(new Event("selectionchange"));')
        click('[data-command="bold"]')
        wait(lambda: evaluate('return Boolean(document.querySelector("#body b, #body strong"))'))
        click('#preview-button')
        assert browser.text('#preview-title') == '最初の原稿'
        assert browser.text('#preview-body') == '月の文章'
        click('#preview-button')
        wait(lambda: '保存済み' in browser.text('#draft-status'))
        browser.go(base + 'write.html')
        assert evaluate('return document.querySelector("#title").value') == '最初の原稿'
        click('#new')
        browser.fill('#title', '別の原稿')
        browser.fill('#body [contenteditable]', 'ここは別の本文', clear=False)
        click('#open')
        assert '別の原稿' in browser.text('#draft-list')
        click('.draft-row:last-child button:first-child')
        assert evaluate('return document.querySelector("#title").value') == '最初の原稿'

        click('.writer-options summary')
        click('#download')
        wait(lambda: (downloads / '最初の原稿.md').is_file())
        assert '**月の文章**' in (downloads / '最初の原稿.md').read_text()
        click('#export')
        wait(lambda: (downloads / '最初の原稿.html').is_file())
        assert '月の文章' in (downloads / '最初の原稿.html').read_text()

        click('#share-button')
        url = wait(lambda: evaluate('return document.querySelector("#share-url").value'))
        assert url.startswith(base + 'write.html#read=')
        reader = helpers['Browser'](driver_port, downloads, root / 'reader-profile', javascript=True)
        reader.go(url)
        wait(lambda: reader.text('#reader-title') == '最初の原稿')
        assert reader.text('#reader-body') == '月の文章'
        reader.go(base + 'write.html#read=invalid')
        reader.call('POST', '/refresh', {})
        wait(lambda: '開けません' in reader.text('#reader-error'))
        click('[data-close="share-dialog"]')
        click('#new')
        browser.fill('#title', 'ブロックの原稿')
        browser.fill('#body [contenteditable]', '/', clear=False)
        wait(lambda: evaluate('return document.querySelector("#block-picker").open'))
        browser.fill('#block-search', '表')
        click('[data-kind="table"]')
        browser.fill('#body th', '見出し', clear=False)
        browser.fill('#body td', '本文', clear=False)
        click('#block-add')
        click('[data-kind="tasks"]')
        browser.fill('#body li span', '原稿を読む', clear=False)
        click('#body li input')
        click('.writer-block:last-child .writer-block-actions button:last-child')
        assert not evaluate('return Boolean(document.querySelector("#body li input"))')
        click('#block-undo')
        assert evaluate('return document.querySelector("#body li input").checked')
        click('#preview-button')
        assert browser.text('#preview-body table td') == '本文'
        assert evaluate('return document.querySelector("#preview-body li input").disabled')
        click('#preview-button')
        wait(lambda: '保存済み' in browser.text('#draft-status'))
        browser.go(base + 'write.html')
        assert evaluate('return document.querySelector("#body li input").checked')
        click('.writer-outline summary')
        wait(lambda: 'タスクリスト' in browser.text('#block-outline'))
        click('.writer-options summary')
        click('#download')
        markdown = downloads / 'ブロックの原稿.md'
        wait(markdown.is_file)
        assert '| 見出し |' in markdown.read_text()
        assert '- [x] 原稿を読む' in markdown.read_text()
        click('#backup')
        backup_path = downloads / 'ブロックの原稿.json'
        wait(backup_path.is_file)
        backup = json.loads(backup_path.read_text())
        assert backup['format'] == 'moonpress-draft' and backup['version'] == 1
        assert '<table>' in backup['document']['body']
        assert 'contenteditable' not in backup['document']['body']
        backup['document']['title'] = '復元した原稿'
        click('#import-backup')
        browser.fill('#import-json', json.dumps(backup, ensure_ascii=False))
        click('#import-form button:not([type=button])')
        wait(lambda: not evaluate('return document.querySelector("#import-dialog").open'))
        browser.go(base + 'write.html')
        assert evaluate('return document.querySelector("#title").value') == '復元した原稿'
        assert browser.text('#body table td') == '本文'
        assert evaluate('return document.querySelector("#body li input").checked')
        click('#open')
        assert '復元した原稿' in browser.text('#draft-list')
        assert 'ブロックの原稿' in browser.text('#draft-list')
        click('[data-close="draft-dialog"]')
        click('#new')
        browser.fill('#title', '効率化の原稿')
        browser.fill('#body [contenteditable]', '月の効率', clear=False)
        wait(lambda: '5文字' not in browser.text('#document-count') and '4文字' in browser.text('#document-count'))
        click('.writer-outline summary')
        wait(lambda: '月の効率' in browser.text('#block-outline'))
        entry = browser.element('#block-outline button')
        browser.fill('#body [contenteditable]', '改訂', clear=False)
        assert browser.call('GET', '/element/' + entry + '/name') == 'button'
        wait(lambda: '6文字' in browser.text('#document-count'))
        wait(lambda: '保存済み' in browser.text('#draft-status'))
        saved = evaluate('return localStorage.getItem("moonpress-writer:v1:" + localStorage.getItem("moonpress-writer:v1:current"))')
        evaluate('document.querySelector("#title").dispatchEvent(new Event("input",{bubbles:true}))')
        wait(lambda: '保存済み' in browser.text('#draft-status'))
        assert saved == evaluate('return localStorage.getItem("moonpress-writer:v1:" + localStorage.getItem("moonpress-writer:v1:current"))')
        click('#focus-mode')
        assert evaluate('return document.body.classList.contains("focus-mode")')
        assert evaluate('return getComputedStyle(document.querySelector(".writer-block-actions")).display') == 'none'
        click('#focus-mode')
        evaluate('window.dispatchEvent(new KeyboardEvent("keydown",{key:"p",ctrlKey:true,shiftKey:true,bubbles:true}))')
        assert not evaluate('return document.querySelector("#preview").hidden')
        click('#preview-button')
        click('#shortcut-help')
        assert 'Ctrl + S' in browser.text('#shortcut-dialog')
        click('[data-close="shortcut-dialog"]')
        click('.writer-find summary')
        browser.fill('#article-search', '効率')
        click('#find-next')
        assert '1 / 1' in browser.text('#find-status')
        click('#open')
        browser.fill('#draft-search', '効率化')
        assert evaluate('return document.querySelectorAll("#draft-list .draft-row").length') == 1
        evaluate('document.querySelector("#draft-kind").value="page";document.querySelector("#draft-kind").dispatchEvent(new Event("change"))')
        assert '一致する下書きはありません' in browser.text('#draft-list')
        evaluate('document.querySelector("#draft-kind").value="";document.querySelector("#draft-kind").dispatchEvent(new Event("change"))')
        click('#draft-list .draft-row button:nth-child(2)')
        assert 'のコピー' in evaluate('return document.querySelector("#title").value')
        click('#open')
        browser.fill('#draft-search', 'のコピー')
        click('#draft-list .draft-row button:last-child')
        evaluate('document.querySelector("#draft-view").value="trash";document.querySelector("#draft-view").dispatchEvent(new Event("change"))')
        assert 'のコピー' in browser.text('#draft-list')
        click('#draft-list .draft-row button')
        evaluate('document.querySelector("#draft-view").value="drafts";document.querySelector("#draft-view").dispatchEvent(new Event("change"))')
        assert 'のコピー' in browser.text('#draft-list')
        browser.fill('#draft-search', '')
        click('#backup-all')
        collection_path = downloads / 'moonpress-drafts.json'
        wait(collection_path.is_file)
        collection = json.loads(collection_path.read_text())
        assert collection['format'] == 'moonpress-drafts' and len(collection['documents']) >= 4
        count_before = evaluate('return Object.keys(localStorage).filter(key=>key.startsWith("moonpress-writer:v1:") && key!=="moonpress-writer:v1:current").length')
        click('[data-close="draft-dialog"]')
        click('.writer-options summary')
        click('#import-backup')
        browser.fill('#import-file', str(collection_path), clear=False)
        wait(lambda: 'ファイルを読み込みました' in browser.text('#import-error'))
        assert json.loads(evaluate('return document.querySelector("#import-json").value'))['format'] == 'moonpress-drafts'
        click('#import-form button:not([type=button])')
        wait(lambda: not evaluate('return document.querySelector("#import-dialog").open'))
        count_after = evaluate('return Object.keys(localStorage).filter(key=>key.startsWith("moonpress-writer:v1:") && key!=="moonpress-writer:v1:current").length')
        assert count_after == count_before + len(collection['documents'])
        click('#import-backup')
        rollback_payload = {'format':'moonpress-drafts','version':1,'documents':[{'title':'容量検証一','body':'<p>一</p>','kind':'post','slug':'quota-one'},{'title':'容量検証二','body':'<p>二</p>','kind':'post','slug':'quota-two'}]}
        browser.fill('#import-json', json.dumps(rollback_payload, ensure_ascii=False))
        evaluate('const original=Storage.prototype.setItem;let writes=0;Storage.prototype.setItem=function(k,v){if(k.startsWith("moonpress-writer:v1:") && k!=="moonpress-writer:v1:current" && ++writes===2)throw new DOMException("test quota","QuotaExceededError");return original.call(this,k,v)};window.restoreStorageForTest=()=>{Storage.prototype.setItem=original;delete window.restoreStorageForTest}')
        click('#import-form button:not([type=button])')
        wait(lambda: '復元できませんでした' in browser.text('#import-error'))
        evaluate('window.restoreStorageForTest()')
        assert count_after == evaluate('return Object.keys(localStorage).filter(key=>key.startsWith("moonpress-writer:v1:") && key!=="moonpress-writer:v1:current").length')
        click('[data-close="import-dialog"]')
        click('#import-backup')
        drop_backup = {'format':'moonpress-draft','version':1,'document':{'title':'ドロップ原稿','body':'<p>安全な本文</p><script>alert(1)</script>','kind':'page','slug':'dropped'}}
        payload = json.dumps(json.dumps(drop_backup, ensure_ascii=False), ensure_ascii=False)
        evaluate('const data=new DataTransfer();data.items.add(new File([' + payload + '],"backup.json",{type:"application/json"}));document.querySelector("#import-dialog").dispatchEvent(new DragEvent("drop",{dataTransfer:data,bubbles:true,cancelable:true}));')
        wait(lambda: 'ドロップ原稿' in evaluate('return document.querySelector("#import-json").value'))
        click('#import-form button:not([type=button])')
        wait(lambda: not evaluate('return document.querySelector("#import-dialog").open'))
        assert browser.text('#body .writer-block-content') == '安全な本文'
        assert not evaluate('return Boolean(document.querySelector("#body script"))')
        click('#block-add')
        click('[data-kind="table"]')
        evaluate('document.querySelector("#body table tr:last-child td:last-child").focus()')
        browser.fill('#body table tr:last-child td:last-child', '\ue004', clear=False)
        assert evaluate('return document.querySelector("#body table").rows.length') == 3
        click('#block-undo')
        assert evaluate('return document.querySelector("#body table").rows.length') == 2
        click('#block-add')
        click('[data-kind="tasks"]')
        browser.fill('#body li span', '次の項目\ue007', clear=False)
        assert evaluate('return document.querySelectorAll("#body li input").length') == 2
        click('#block-add')
        click('[data-kind="pre"]')
        browser.fill('#body textarea', 'moon', clear=False)
        evaluate('const input=document.querySelector("#body textarea");input.focus();input.setSelectionRange(0,0)')
        browser.fill('#body textarea', '\ue004', clear=False)
        assert evaluate('return document.querySelector("#body textarea").value').startswith('  ')
        wait(lambda: '保存済み' in browser.text('#draft-status'))
        click('#export')
        output = downloads / 'dropped.html'
        wait(output.is_file)
        assert 'img{max-width:100%;height:auto}' in output.read_text()
        assert 'pre{white-space:pre-wrap}' in output.read_text()
        assert 'alert(1)' not in output.read_text()
        evaluate('const key="moonpress-writer:v1:"+localStorage.getItem("moonpress-writer:v1:current");const next=JSON.parse(localStorage.getItem(key));next.title="別タブの変更";localStorage.setItem(key,JSON.stringify(next))')
        browser.fill('#title', '古いタブから変更')
        evaluate('window.dispatchEvent(new KeyboardEvent("keydown",{key:"s",ctrlKey:true,bubbles:true}))')
        assert '別タブで原稿が更新' in browser.text('#draft-status')
        assert '別タブの変更' in evaluate('return localStorage.getItem("moonpress-writer:v1:"+localStorage.getItem("moonpress-writer:v1:current"))')
        assert evaluate('const event=new Event("beforeunload",{cancelable:true});window.dispatchEvent(event);return event.defaultPrevented')
        print('Pages editor: formatting, reader, draft search, recoverable trash, no-op writes, import files/drop/collections, keyboard editing, export and conflicting tabs passed.')
    finally:
        if reader:
            reader.quit()
        if browser:
            browser.quit()
        for process in (driver, server):
            process.terminate()
            process.wait(timeout=8)
