/**
 * CloudCannon experiment build — reads local `_data/cms` only.
 * Does NOT call Sanity at build time (Sanity on `site/` / main is untouched).
 */
const fs = require('fs')
const path = require('path')

const CMS = path.join(__dirname, '_data/cms')

function readJson(file, fallback) {
  const full = path.join(CMS, file)
  if (!fs.existsSync(full)) return fallback
  return JSON.parse(fs.readFileSync(full, 'utf8'))
}

function readJsonDir(dir) {
  const full = path.join(CMS, dir)
  if (!fs.existsSync(full)) return []
  // Recursive: CloudCannon offers "Move to new folder" on these collections and
  // that cannot be hidden on its own, so a record nested in a subfolder must
  // still be found rather than silently disappearing from the site.
  const walk = (d) =>
    fs.readdirSync(d, {withFileTypes: true}).flatMap((e) => {
      const p = path.join(d, e.name)
      return e.isDirectory() ? walk(p) : e.name.endsWith('.json') ? [p] : []
    })
  return walk(full)
    .map((p) => {
      const data = JSON.parse(fs.readFileSync(p, 'utf8'))
      // Relative to the collection root (not just the basename) so a file moved
      // into a subfolder can't collide with a same-named file elsewhere.
      data._slug = path.relative(full, p).replace(/\.json$/, '').split(path.sep).join('/')
      return data
    })
}

function loadSitePages() {
  const pages = readJsonDir('pages')
  return pages.reduce((acc, p) => {
    if (p.pageId) acc[p.pageId] = p
    return acc
  }, {})
}

function loadSiteImages() {
  return readJsonDir('site-images').reduce((acc, i) => {
    if (i.key) acc[i.key] = i
    return acc
  }, {})
}

/** Map legacy `day` strings onto `days[]` + ensure `pauses` exists (main calendar shape). */
function normalizeServiceTime(s) {
  const RANGE = {
    'Mon–Thu': ['Monday', 'Tuesday', 'Wednesday', 'Thursday'],
    'Mon-Thu': ['Monday', 'Tuesday', 'Wednesday', 'Thursday'],
  }
  if (!Array.isArray(s.days) || !s.days.length) {
    if (s.day && RANGE[s.day]) s.days = RANGE[s.day]
    else if (s.day) s.days = [s.day]
    else s.days = []
  }
  if (!Array.isArray(s.pauses)) s.pauses = []
  return s
}

module.exports = function (eleventyConfig) {
  eleventyConfig.addPassthroughCopy({assets: 'assets'})
  eleventyConfig.addPassthroughCopy({tokens: 'tokens'})
  eleventyConfig.addPassthroughCopy({'styles.css': 'styles.css'})
  eleventyConfig.addPassthroughCopy({'components.css': 'components.css'})
  eleventyConfig.addPassthroughCopy({'image-slot.js': 'image-slot.js'})

  /**
   * The site used to live under /ui_kits/website/ (a leftover of the original
   * design kit). Pages are now built at the root; leave a small redirect page
   * at each old address so existing links, bookmarks and search results still
   * land on the right page.
   */
  eleventyConfig.on('eleventy.after', ({dir}) => {
    const out = dir.output
    const legacy = path.join(out, 'ui_kits', 'website')
    fs.mkdirSync(legacy, {recursive: true})
    const stub = (to) =>
      `<!doctype html>\n<html lang="en-GB"><head><meta charset="utf-8" />` +
      `<title>Emmanuel Church</title><meta name="robots" content="noindex" />` +
      `<link rel="canonical" href="${to}" /><meta http-equiv="refresh" content="0;url=${to}" />` +
      `<script>location.replace(${JSON.stringify(to)} + location.search + location.hash)</script>` +
      `</head><body><p><a href="${to}">Continue to Emmanuel Church</a></p></body></html>\n`
    for (const f of fs.readdirSync(out)) {
      if (!f.endsWith('.html')) continue
      fs.writeFileSync(path.join(legacy, f), stub(f === 'index.html' ? '/' : '/' + f))
    }
  })

  /** Render a CloudCannon markdown field (bold, links, lists; inline HTML kept). */
  const md = require('markdown-it')({html: true, linkify: false, typographer: false})
  eleventyConfig.addFilter('md', (text) => (text ? md.render(String(text)) : ''))

  eleventyConfig.addGlobalData('cmsMeta', () => readJson('_meta.json', {}))

  eleventyConfig.addGlobalData('serviceTimes', () => {
    return readJsonDir('service-times')
      .filter((s) => s.active !== false)
      .map((s) => normalizeServiceTime(s))
      .sort((a, b) => (a.order || 0) - (b.order || 0))
  })

  eleventyConfig.addGlobalData('people', () => {
    return readJsonDir('people').sort((a, b) => (a.order || 0) - (b.order || 0))
  })

  eleventyConfig.addGlobalData('roomRates', () => {
    return readJsonDir('room-rates').sort((a, b) => (a.order || 0) - (b.order || 0))
  })

  const loadEventsByDate = () => {
    // An event's URL comes from its filename, which CloudCannon guarantees is
    // unique: creating a record names the file after the title, and duplicating
    // one appends "-copy". Deriving the URL from a stored field instead meant a
    // duplicate carried the original's URL and broke the build.
    // Slugify the filename: CloudCannon allows spaces and capitals in file
    // names, which are not safe in a URL.
    const slugify = (v) =>
      String(v || '')
        .toLowerCase()
        .replace(/['’]/g, '')
        .replace(/[^a-z0-9/]+/g, '-')
        .replace(/^-+|-+$/g, '')

    const events = readJsonDir('events').map((e) => ({...e, slug: slugify(e._slug)}))

    // Sort on the real date and time. Some records store a plain date and
    // others a full datetime, so compare parsed values rather than strings.
    const when = (e) => {
      const d = String(e.date || '').slice(0, 10)
      const t = /^\d{1,2}:\d{2}$/.test(String(e.start_time || '')) ? e.start_time : '00:00'
      const ms = Date.parse(`${d}T${t}:00Z`)
      return Number.isNaN(ms) ? -Infinity : ms
    }
    return events.sort((a, b) => when(b) - when(a))
  }

  // Newest first, strictly by date. Used where order must follow the calendar,
  // such as the Newer/Older links on each event page.
  eleventyConfig.addGlobalData('eventsByDate', loadEventsByDate)

  // Featured events first (newest first among them), then the rest newest
  // first. This is the order on the events page and the home page.
  eleventyConfig.addGlobalData('events', () => {
    const byDate = loadEventsByDate()
    return [...byDate.filter((e) => e.featured), ...byDate.filter((e) => !e.featured)]
  })

  eleventyConfig.addGlobalData('otherEvents', () => {
    return readJsonDir('other-events').sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))
  })

  eleventyConfig.addGlobalData('news', () => readJsonDir('news'))

  eleventyConfig.addGlobalData('siteImages', () => loadSiteImages())

  eleventyConfig.addGlobalData('sitePages', () => loadSitePages())

  // Nunjucks filter: render a list of weekday names as readable text.
  // Consecutive runs collapse into a range: Mon,Tue,Wed,Thu -> "Mon–Thu".
  // Event date/time display. `date` is stored as London wall-clock time with no
  // zone suffix (e.g. "2026-06-07T10:30:00"), so it always reads back exactly as
  // it was entered. The date parts are taken from the string rather than parsed
  // into a Date, so the build machine's timezone can never shift the day.
  eleventyConfig.addFilter('eventDate', (value) => {
    if (!value) return ''
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value))
    if (!m) return value
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
    if (isNaN(d)) return value
    return d.toLocaleDateString('en-GB', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
    }).replace(',', '')
  })

  // Times are stored 24-hour ("18:30"). Tolerates a hand-typed "9:30 am".
  const parseTime = (value) => {
    const m = /^\s*(\d{1,2}):(\d{2})\s*(am|pm)?\s*$/i.exec(String(value || ''))
    if (!m) return null
    let h = Number(m[1])
    const ap = (m[3] || '').toLowerCase()
    if (ap === 'pm' && h < 12) h += 12
    if (ap === 'am' && h === 12) h = 0
    return { h, m: m[2] }
  }
  const clock = (p) => `${p.h % 12 || 12}${p.m === '00' ? '' : ':' + p.m}`
  const suffix = (p) => (p.h < 12 ? 'am' : 'pm')

  const to12Hour = (value) => {
    const p = parseTime(value)
    return p ? clock(p) + suffix(p) : String(value || '')
  }

  eleventyConfig.addFilter('formatTime', to12Hour)

  // A start time, plus an end time when one is set. The suffix is shared when
  // both fall in the same half of the day: "9–9:30am", not "9am–9:30am".
  eleventyConfig.addFilter('timeRange', (item) => {
    if (!item) return ''
    const a = parseTime(item.start_time)
    if (!a) return to12Hour(item.start_time) || to12Hour(item.end_time)
    const b = parseTime(item.end_time)
    if (!b) return clock(a) + suffix(a)
    return suffix(a) === suffix(b)
      ? `${clock(a)}–${clock(b)}${suffix(b)}`
      : `${clock(a)}${suffix(a)}–${clock(b)}${suffix(b)}`
  })

  // "2026-06-07" (or a legacy "...T18:30:00") -> "2026-06-07", for the calendar.
  // A YouTube URL as copied from the browser will not load in an iframe, so
  // pull out the video id and build the embed address. Uses the -nocookie host
  // so nothing is set until a visitor actually presses play. Returns '' for
  // anything that is not a recognisable YouTube link.
  eleventyConfig.addFilter('youtubeEmbed', (url) => {
    const m = /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/.exec(
      String(url || '')
    )
    return m ? `https://www.youtube-nocookie.com/embed/${m[1]}` : ''
  })

  eleventyConfig.addFilter('isoDate', (value) => String(value || '').slice(0, 10))

  // True for links that leave the site (http/https), so they can open in a new tab.
  // Registered under both spellings: the CloudCannon visual editor lowercases
  // filter names when it re-serialises a template, and Nunjucks filter lookup is
  // case-sensitive, so `| isexternal` would otherwise fail the whole build.
  const isExternal = (href) => /^https?:\/\//i.test(String(href || ''))
  eleventyConfig.addFilter('isExternal', isExternal)
  eleventyConfig.addFilter('isexternal', isExternal)

  eleventyConfig.addFilter('dayLabel', (days) => {
    const ORDER = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
    const list = (days || []).filter((d) => ORDER.includes(d))
    if (!list.length) return ''
    if (list.length === 1) return list[0]
    if (list.length === 7) return 'Every day'
    // Order Monday-first so weekday ranges read naturally
    const weekOrder = ORDER.slice(1).concat(ORDER[0])
    const idx = list.map((d) => weekOrder.indexOf(d)).sort((a, b) => a - b)
    const short = (i) => weekOrder[i].slice(0, 3)
    const runs = []
    let start = idx[0],
      prev = idx[0]
    for (let i = 1; i <= idx.length; i++) {
      if (i < idx.length && idx[i] === prev + 1) {
        prev = idx[i]
        continue
      }
      runs.push(
        start === prev
          ? weekOrder[start]
          : prev - start === 1
            ? `${short(start)} & ${short(prev)}`
            : `${short(start)}\u2013${short(prev)}`
      )
      if (i < idx.length) {
        start = idx[i]
        prev = idx[i]
      }
    }
    return runs.join(', ')
  })

  eleventyConfig.addFilter('bioParagraphs', (bioArray) => {
    if (!bioArray || !bioArray.length) return ''
    return bioArray.map((t) => `<p>${t}</p>`).join('')
  })

  /** Look up one collection item by filename slug (e.g. sung-eucharist). */
  eleventyConfig.addFilter('bySlug', (items, slug) => {
    if (!items || !slug) return null
    return items.find((i) => i._slug === slug || i.pageId === slug) || null
  })

  /** Resolve [{slug, body?}, ...] against serviceTimes.
   *  Empty/missing body → use the collection description (so changing slug picks up new copy after rebuild). */
  eleventyConfig.addFilter('resolveServices', (refs, serviceTimes) => {
    if (!refs || !refs.length) return []
    return refs
      .map((ref) => {
        const slug = typeof ref === 'string' ? ref : ref && ref.slug
        const svc = (serviceTimes || []).find((s) => s._slug === slug)
        if (!svc) return null
        const override = typeof ref === 'object' && ref.body != null ? String(ref.body).trim() : ''
        const cardBody = override || svc.description || ''
        return Object.assign({}, svc, {slug, cardBody})
      })
      .filter(Boolean)
  })

  /**
   * Order services for the homepage: Sunday first, then the rest of the week
   * by the earliest day each one runs, and by clock time within a day.
   */
  eleventyConfig.addFilter('byDayThenTime', (services) => {
    const WEEK = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
    const dayRank = (s) => {
      const idx = (s.days || []).map((d) => WEEK.indexOf(d)).filter((i) => i >= 0)
      // Services with no day recorded sort last rather than ahead of Sunday.
      return idx.length ? Math.min(...idx) : WEEK.length
    }
    // parseTime understands "18:30" and a hand-typed "6:30 pm" alike; reading
    // only the digits would put a "6:30 pm" service before the 8am one.
    const minutes = (s) => {
      const p = parseTime(s.start_time)
      return p ? p.h * 60 + Number(p.m) : 24 * 60
    }
    return [...(services || [])].sort(
      (a, b) => dayRank(a) - dayRank(b) || minutes(a) - minutes(b)
    )
  })

  /** Resolve [slug | {slug}, ...] against people collection. */
  eleventyConfig.addFilter('resolvePeople', (slugs, people) => {
    if (!slugs || !slugs.length) return []
    return slugs
      .map((ref) => {
        const slug = typeof ref === 'string' ? ref : ref && ref.slug
        return (people || []).find((p) => p._slug === slug)
      })
      .filter(Boolean)
  })

  eleventyConfig.addFilter('portableText', (blocks) => {
    if (!blocks || !blocks.length) return ''
    return blocks
      .map((block) => {
        if (block._type !== 'block') return ''
        const tag = block.style === 'h2' ? 'h2' : block.style === 'h3' ? 'h3' : 'p'
        const html = (block.children || [])
          .map((span) => {
            let text = (span.text || '')
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;')
            if (!span.marks || !span.marks.length) return text
            if (span.marks.includes('strong')) text = `<strong>${text}</strong>`
            if (span.marks.includes('em')) text = `<em>${text}</em>`
            if (block.markDefs) {
              block.markDefs.forEach((def) => {
                if (span.marks.includes(def._key) && def._type === 'link') {
                  text = `<a href="${def.href}">${text}</a>`
                }
              })
            }
            return text
          })
          .join('')
        return `<${tag}>${html}</${tag}>`
      })
      .join('\n')
  })

  return {
    dir: {
      input: '_templates',
      output: 'dist',
      includes: '_includes',
    },
    htmlTemplateEngine: 'njk',
    markdownTemplateEngine: 'njk',
  }
}
