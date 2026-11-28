# Accessible Ads list

A small, free add-on that makes Meta Ads Manager usable with VoiceOver and other screen readers.

Ads Manager's campaign table is built in a way that screen readers can't read: VoiceOver says "table, 13 columns, 1 row" and never reaches the campaigns. This add-on puts a simple, readable table on the page. It has one row per campaign, ad set or ad, with real checkboxes, on/off switches, and Edit and Open buttons that press the real Ads Manager controls.

- **Install and guide (VoiceOver-first):** https://yasiraj.github.io/accessible-ads-list/
- **Privacy:** it runs only in your own browser and only on Ads Manager. It sends nothing anywhere and stores nothing.
- **Shortcut:** Control + Shift + L jumps to the list.
- **Known limit:** only the columns Ads Manager draws on screen are listed. To include a column, move it further left with Ads Manager's Columns menu.

## Files

- `index.html`: the install guide
- `accessible-ads-list.user.js`: for the free Userscripts app in Safari (or Tampermonkey)
- `bookmarklet.txt`: a one-click bookmark, if you don't want to install anything
- `chrome-extension/`: the same tool as an unpacked Chrome extension
- `src/ads-list.js`: the readable source

Feedback and fixes are welcome: open an issue.

MIT licensed.
