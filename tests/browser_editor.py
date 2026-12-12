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
      if (spec.method === 'observe') return {loaded:145, state:'observed', targets:['DIRECT']};
      if (spec.method === 'candidates') return {ALL:1, HK:0, JP:1, TW:0, US:0, SG:0};
      if (spec.method === 'catalog') return {items: window.catalog,report:window.report};
      if (spec.method === 'sync' && write) {
        window.report = {xai:{count:4,added:4,removed:0,state:'pending',last_success:1234567890},cursor:{count:5,added:5,removed:0,state:'pending',last_success:1234567890}};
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
    page.set_default_timeout(4500)

    def go(name):
        page.get_by_role("button", name=name, exact=True).click()

    expect(page.locator('[aria-current="step"]')).to_contain_text("设置分组")
    expect(page.get_by_label("规则域名")).to_be_hidden()
    expect(page.get_by_text("保存草稿", exact=True)).to_be_hidden()
    page.emulate_media(color_scheme="dark")
    root = page.locator(".ocr")
    expect(root).to_have_css("color-scheme", "dark")
    page.evaluate("document.documentElement.dataset.darkmode='false'")
    expect(root).to_have_css("color-scheme", "light")
    page.get_by_role("button", name="深色", exact=True).click()
    expect(root).to_have_css("color-scheme", "dark")
    page.evaluate("mount()")
    expect(root).to_have_css("color-scheme", "dark")
    page.get_by_role("button", name="浅色", exact=True).click()
    page.evaluate("document.documentElement.dataset.darkmode='true'")
    expect(root).to_have_css("color-scheme", "light")
    page.get_by_role("button", name="跟随 LuCI", exact=True).click()
    expect(root).to_have_css("color-scheme", "dark")
    page.evaluate("document.documentElement.dataset.darkmode='false'")
    page.get_by_label("新分组名称").fill("未提交")
    page.get_by_role("button", name="检查分流", exact=True).press("Enter")
    expect(page.locator('[aria-current="step"]')).to_have_text("3检查分流")
    page.get_by_label("规则域名").fill("sample.example")
    go("核对应用")
    expect(page.get_by_text("保存草稿", exact=True)).to_have_count(0)
    expect(page.locator(".ocr-todo")).to_contain_text("未提交")
    go("检查分流")
    expect(page.get_by_label("规则域名")).to_have_value("sample.example")
    page.get_by_label("规则域名").fill("")
    go("设置分组")
    expect(page.get_by_label("新分组名称")).to_have_value("未提交")
    page.get_by_label("新分组名称").fill("")
    go("仅用直连和拒绝")
    expect(page.locator('[aria-current="step"]')).to_contain_text("选择服务")
    go("上一步")
    page.get_by_label("新分组名称").fill("游戏 香港")
    page.get_by_label("新分组名称").press("Enter")
    go("下一步，选择服务")
    page.get_by_label("搜索规则源").fill("cursor")
    expect(page.locator(".ocr-source")).to_have_count(1)
    page.get_by_label("Cursor 规则去向").select_option("游戏 香港")
    expect(page.get_by_role("button", name="立即同步")).to_have_count(0)
    page.get_by_label("每日 04:20 自动同步").check()
    page.get_by_label("搜索规则源").fill("Grok")
    page.get_by_label("Grok 规则去向").select_option("游戏 香港")
    go("下一步，检查分流")
    page.get_by_label("规则域名").fill("unfinished.")
    go("上一步")
    go("下一步，检查分流")
    expect(page.get_by_label("规则域名")).to_have_value("unfinished.")
    expect(page.locator(".ocr-row")).to_have_count(0)
    page.get_by_label("规则域名").fill("")
    for host, kind, target in [
        ("login.game.example", "DOMAIN", "DIRECT"),
        ("game.example", "DOMAIN-SUFFIX", "游戏 香港"),
    ]:
        page.get_by_label("匹配类型").select_option(kind)
        page.get_by_label("规则域名").fill(host)
        page.get_by_label("规则去向", exact=True).select_option(target)
        go("添加规则")
    go("上一步")
    go("上一步")
    expect(page.get_by_role("button", name="删除分组 游戏 香港")).to_be_disabled()
    go("下一步，选择服务")
    go("下一步，检查分流")
    page.get_by_label("查询域名").fill("login.game.example")
    output = page.locator("[data-result]")
    expect(output).to_contain_text("DIRECT")
    page.get_by_role("button", name="上移第 2 条").click()
    expect(output).to_contain_text("游戏 香港")
    expect(page.locator(".ocr-diagnosis:visible")).to_contain_text("第 1 条遮挡第 2 条")
    expect(page.locator(".ocr-query")).to_contain_text("无法静态判断")
    page.get_by_role("button", name="查询运行状态").click()
    expect(page.locator(".ocr-observed")).to_contain_text("145")
    expect(page.locator(".ocr-observed")).to_contain_text("DIRECT")
    page.get_by_label("启用第 1 条").uncheck()
    expect(output).to_contain_text("DIRECT")
    page.get_by_label("启用第 1 条").check()
    go("下一步，核对应用")
    go("修改域名规则")
    expect(page.get_by_label("查询域名")).to_have_value("login.game.example")
    go("返回核对")
    go("保存草稿")
    expect(page.get_by_role("status")).to_contain_text("已保存")
    page.evaluate("mount()")
    expect(page.get_by_label("Cursor 规则去向")).to_have_value("游戏 香港")
    expect(page.get_by_label("Grok 规则去向")).to_have_value("游戏 香港")
    go("核对应用")
    expect(page.locator(".ocr-todo")).to_contain_text("待首次同步")
    go("修改服务去向")
    expect(page.get_by_label("每日 04:20 自动同步")).to_be_checked()
    go("返回核对")
    go("立即同步")
    expect(page.get_by_role("status")).to_contain_text("同步完成", timeout=9000)
    go("修改服务去向")
    page.get_by_label("搜索规则源").fill("cursor")
    expect(page.get_by_text("上次成功", exact=False)).to_be_visible()
    go("返回核对")
    go("修改域名规则")
    page.get_by_label("查询域名").fill("login.game.example")
    expect(output).to_contain_text("游戏 香港")
    go("返回核对")
    review = page.get_by_role("button", name="查看应用差异")
    confirm = page.get_by_role("button", name="确认应用并重启 OpenClash")
    review.click()
    expect(confirm).to_be_visible()
    assert not page.evaluate("window.applied")
    go("修改域名规则")
    page.get_by_label("启用第 1 条").uncheck()
    expect(confirm).to_have_count(0)
    go("返回核对")
    expect(review).to_have_count(0)
    go("修改域名规则")
    page.get_by_label("启用第 1 条").check()
    go("返回核对")
    review.click()
    for width in (1080, 375):
        page.set_viewport_size({"width": width, "height": 800})
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        page.screenshot(path=ROOT / "build" / f"editor-{width}.png", full_page=True)
    confirm.click()
    expect(page.get_by_role("status")).to_contain_text("已应用")
    assert page.evaluate("window.applied")
    go("修改代理分组")
    page.get_by_role("button", name="改名 游戏 香港").click()
    page.get_by_label("新分组名称").fill("备用")
    page.get_by_label("新分组名称").press("Enter")
    expect(output).to_contain_text("备用")
    expect(page.get_by_label("Cursor 规则去向")).to_have_value("备用")
    go("返回核对")
    go("修改服务去向")
    page.get_by_label("Cursor 规则去向").select_option("")
    page.get_by_label("搜索规则源").fill("Grok")
    page.get_by_label("Grok 规则去向").select_option("")
    go("返回核对")
    go("修改域名规则")
    page.get_by_role("button", name="编辑第 1 条").click()
    page.get_by_label("规则域名").fill("other.example")
    go("更新规则")
    expect(output).to_contain_text("DIRECT")
    page.get_by_role("button", name="删除第 1 条").click()
    go("返回核对")
    go("修改代理分组")
    page.get_by_role("button", name="删除分组 备用").click()
    go("返回核对")
    page.evaluate("window.deny = true")
    page.get_by_role("button", name="保存草稿").click()
    expect(page.get_by_role("status")).to_contain_text("保存未确认")
    page.evaluate("window.deny = false")
    page.evaluate("localStorage.setItem('draft','')")
    page.get_by_role("button", name="保存草稿").click()
    expect(page.get_by_role("status")).to_contain_text("已变化")
    assert page.evaluate("localStorage.getItem('draft')") == ""
    page.evaluate("mount(false)")
    expect(review).to_have_count(0)
    go("下一步，选择服务")
    go("下一步，检查分流")
    expect(page.get_by_role("button", name="添加规则")).to_be_disabled()
    expect(page.get_by_role("button", name="保存草稿")).to_have_count(0)
    expect(page.get_by_label("查询域名")).to_be_enabled()
    page.evaluate("mount()")
    page.get_by_text("备份与迁移").click()
    source = page.get_by_label("迁移数据")
    preview = page.get_by_role("button", name="预览导入")
    accept = page.get_by_role("button", name="确认导入草稿")
    backup = dict(
        version=1, groups=["服务"], regions=["HK"], rules=[], sources=[], private="discard"
    )
    for bad in [
        dict(backup, version=2),
        dict(backup, groups=["服务", "服务"]),
        dict(backup, sources=[dict(id="cursor", target="missing")]),
    ]:
        source.fill(json.dumps(bad))
        preview.click()
        expect(accept).to_have_count(0)
    source.fill(json.dumps(backup))
    preview.click()
    expect(accept).to_be_disabled()
    page.get_by_label("映射地区 服务").select_option("JP")
    accept.click()
    expect(page.get_by_label("地区 服务", exact=True)).to_have_value("JP")
    page.get_by_role("button", name="导出策略").click()
    assert json.loads(source.input_value()) == dict(
        version=1, groups=["服务"], regions=["JP"], rules=[], sources=[]
    )
    legacy = {
        "user": {
            "proxy-groups": [{"name": "旧组", "type": "select"}],
            "rules": ["DOMAIN,auth.example,旧组", "MATCH,DIRECT"],
            "script": "window.executed=true",
        },
        "subscription": {"rules": ["DOMAIN,foreign.example,DIRECT"]},
    }
    for _ in range(2):
        source.fill(json.dumps(legacy))
        preview.click()
        expect(page.locator(".ocr-import")).to_contain_text("未迁移")
        accept.click()
        expect(page.locator(".ocr-row")).to_have_count(1)
    page.get_by_role("button", name="撤销导入").click()
    expect(page.locator(".ocr-row")).to_have_count(0)
    assert not page.evaluate("window.executed || localStorage.getItem('draft')")
    fixture = dict(
        version=1,
        groups=["CDN", "cdn"],
        sources=[dict(id="unknown", target="CDN")],
        rules=[dict(type="DOMAIN", domain="auth.cdn.example", target="missing", enabled=True)] * 2,
    )
    page.evaluate("data=>localStorage.setItem('draft',JSON.stringify(data))", fixture)
    page.evaluate("mount()")
    go("核对应用")
    for text in ["大小写", "重复", "分组不存在", "来源缺失"]:
        expect(page.locator(".ocr-diagnosis:visible")).to_contain_text(text)
    expect(page.get_by_role("button", name="查看应用差异")).to_have_count(0)


if __name__ == "__main__":
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome")
        exercise(browser.new_page())
        browser.close()
