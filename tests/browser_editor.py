"""Exercise the actual LuCI view with a local, credential-free RPC stub."""

import json
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SOURCE = (ROOT / "htdocs/luci-static/resources/view/openclash-rules/editor.js").read_text(
    encoding="utf-8"
)
BOOT = """
window.mount = async (write = true) => {
  const rpc = {declare: spec => async (...args) => {
    if (spec.object === 'openclash-rules') {
      if (spec.method === 'catalog') return {items: window.catalog,report:window.report};
      if (spec.method === 'sync' && write) {
        window.report = {cursor:{count:5,added:5,removed:0,state:'pending',last_success:1234567890}};
        return {state:'running'};
      }
      if (spec.method === 'plan') return {
        changed:true, fingerprint:'test',
        before:{groups:[],rules:[]}, after:{groups:['游戏 香港'],rules:['DOMAIN,game.example,DIRECT']}
      };
      if (spec.method === 'apply' && args[0] === 'test' && write) {
        window.applied = true;
        return {state:'running'};
      }
      if (spec.method === 'status') return {state:'done',message:window.applied?'已应用':'同步完成'};
      throw Error('denied');
    }
    if (args[0] !== 'openclash_rules') throw Error('out of scope');
    if (spec.method === 'get') return {data: localStorage.getItem('draft') || ''};
    if (!write || window.deny) throw Error('denied');
    if (spec.method === 'set') window.staged = args[2].data;
    else if (spec.method === 'commit') localStorage.setItem('draft', window.staged);
    else throw Error('unsupported');
  }};
  const editor = Function('view','rpc','L', SOURCE)({extend: v => v},rpc,{hasViewPermission:()=>write});
  document.body.replaceChildren(editor.render(await editor.load()));
}
"""


def exercise(page):
    page.route(
        "http://localhost/**",
        lambda route: route.fulfill(
            content_type="text/html",
            body="""<!doctype html><meta charset=utf-8>
        <meta name=viewport content="width=device-width,initial-scale=1">
        <style>body{font:14px sans-serif;margin:16px;max-width:1060px}
        input,select,button{font:inherit}</style>""",
        ),
    )
    page.goto("http://localhost/")
    data = (ROOT / "root/usr/share/openclash-rules/catalog.json").read_text(encoding="utf-8")
    page.evaluate("items => window.catalog = items", json.loads(data))
    page.add_script_tag(content=BOOT.replace("SOURCE", json.dumps(SOURCE)))
    page.evaluate("mount()")
    page.get_by_label("新分组名称").fill("游戏 香港")
    page.get_by_label("新分组名称").press("Enter")
    page.get_by_text("规则库", exact=False).first.click()
    page.get_by_label("搜索规则源").fill("cursor")
    expect(page.locator(".ocr-source")).to_have_count(1)
    page.get_by_label("Cursor 规则去向").select_option("游戏 香港")
    expect(page.get_by_role("button", name="立即同步")).to_be_disabled()
    page.get_by_label("每日 04:20").check()
    page.get_by_label("搜索规则源").fill("Grok")
    page.get_by_label("Grok 规则去向").select_option("游戏 香港")
    page.get_by_text("规则库", exact=False).first.click()
    for host, kind, target in [
        ("login.game.example", "DOMAIN", "DIRECT"),
        ("game.example", "DOMAIN-SUFFIX", "游戏 香港"),
    ]:
        page.get_by_label("匹配类型").select_option(kind)
        page.get_by_label("规则域名").fill(host)
        page.get_by_label("规则去向", exact=True).select_option(target)
        page.get_by_role("button", name="添加规则").click()
    expect(page.get_by_role("button", name="删除分组 游戏 香港")).to_be_disabled()
    page.get_by_label("查询域名").fill("login.game.example")
    output = page.locator("[data-result]")
    expect(output).to_contain_text("DIRECT")
    page.get_by_role("button", name="上移第 2 条").click()
    expect(output).to_contain_text("游戏 香港")
    page.get_by_label("启用第 1 条").uncheck()
    expect(output).to_contain_text("DIRECT")
    page.get_by_label("启用第 1 条").check()
    page.get_by_role("button", name="保存草稿").click()
    expect(page.get_by_role("status")).to_contain_text("已保存")
    page.evaluate("mount()")
    page.get_by_label("查询域名").fill("login.game.example")
    expect(page.get_by_label("Cursor 规则去向")).to_have_value("游戏 香港")
    expect(page.get_by_label("Grok 规则去向")).to_have_value("游戏 香港")
    page.locator(".ocr-library > summary").click()
    expect(page.get_by_label("每日 04:20")).to_be_checked()
    page.get_by_role("button", name="立即同步").click()
    expect(page.get_by_text("上次成功", exact=False)).to_be_visible()
    page.get_by_label("搜索规则源").fill("cursor")
    expect(output).to_contain_text("游戏 香港")
    review = page.get_by_role("button", name="查看应用差异")
    confirm = page.get_by_role("button", name="确认应用并重启 OpenClash")
    review.click()
    expect(confirm).to_be_visible()
    assert not page.evaluate("window.applied")
    page.get_by_label("启用第 1 条").uncheck()
    expect(confirm).to_have_count(0)
    expect(review).to_be_disabled()
    page.get_by_label("启用第 1 条").check()
    review.click()
    for width in (1080, 375):
        page.set_viewport_size({"width": width, "height": 800})
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        page.screenshot(path=ROOT / "build" / f"editor-{width}.png", full_page=True)
    confirm.click()
    expect(page.get_by_role("status")).to_contain_text("已应用")
    assert page.evaluate("window.applied")
    page.get_by_role("button", name="改名 游戏 香港").click()
    page.get_by_label("新分组名称").fill("备用")
    page.get_by_label("新分组名称").press("Enter")
    expect(output).to_contain_text("备用")
    expect(page.get_by_label("Cursor 规则去向")).to_have_value("备用")
    page.get_by_label("Cursor 规则去向").select_option("")
    page.get_by_label("搜索规则源").fill("Grok")
    page.get_by_label("Grok 规则去向").select_option("")
    page.get_by_role("button", name="编辑第 1 条").click()
    page.get_by_label("规则域名").fill("other.example")
    page.get_by_role("button", name="更新规则").click()
    expect(output).to_contain_text("DIRECT")
    page.get_by_role("button", name="删除第 1 条").click()
    page.get_by_role("button", name="删除分组 备用").click()
    page.evaluate("window.deny = true")
    page.get_by_role("button", name="保存草稿").click()
    expect(page.get_by_role("status")).to_contain_text("保存未确认")
    page.evaluate("window.deny = false")
    page.evaluate("localStorage.setItem('draft','')")
    page.get_by_role("button", name="保存草稿").click()
    expect(page.get_by_role("status")).to_contain_text("已变化")
    assert page.evaluate("localStorage.getItem('draft')") == ""
    page.evaluate("mount(false)")
    expect(review).to_be_disabled()
    expect(page.get_by_role("button", name="添加规则")).to_be_disabled()
    expect(page.get_by_role("button", name="保存草稿")).to_be_disabled()
    expect(page.get_by_label("查询域名")).to_be_enabled()


if __name__ == "__main__":
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome")
        exercise(browser.new_page())
        browser.close()
