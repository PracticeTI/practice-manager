// `/settings/*` is an alias tree for `/admin/settings/*` — see `settings/page.jsx` and
// `settings/system-state/page.jsx`. The cross-domain feedback list is implemented next to the
// other settings tools so it inherits the settings layout; this re-export is the path the
// Management button on the settings page links to.
export { default, metadata } from '../../admin/settings/feedback/page'
