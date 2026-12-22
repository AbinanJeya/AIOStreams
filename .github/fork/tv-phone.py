"""Fork only. Signs the TV in as a phone that scanned its code would: tv-phone.py <page> <server> <screenshots>"""
import sys

from playwright.sync_api import expect, sync_playwright

page_url, server, shots = sys.argv[1:4]
with sync_playwright() as play:
    browser = play.chromium.launch(channel="chrome")
    page = browser.new_page(viewport={"width": 390, "height": 780})
    page.goto(page_url)
    page.get_by_label("Server address").fill(server + "0")
    page.get_by_role("button", name="Continue").click()
    expect(page.get_by_role("alert")).to_contain_text("No server answered")
    page.get_by_label("Server address").fill(server)
    page.screenshot(path=f"{shots}/phone-1-address.png")
    page.get_by_role("button", name="Continue").click()
    expect(page.get_by_label("User name")).to_have_value("test", timeout=40_000)
    page.get_by_label("Password").fill("wrong")
    page.get_by_role("button", name="Sign in").click()
    expect(page.get_by_role("alert")).to_contain_text("did not match")
    page.get_by_label("Password").fill("made-up")
    page.screenshot(path=f"{shots}/phone-2-account.png")
    page.get_by_role("button", name="Sign in").click()
    expect(page.get_by_text("Your TV is signing in")).to_be_visible(timeout=20_000)
    page.screenshot(path=f"{shots}/phone-3-done.png")
    browser.close()
