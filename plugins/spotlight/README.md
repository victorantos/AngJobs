# spotlight

Banners for your own product, a friend's project or a sponsor. A banner stands at the end of every
post, or exactly where you ask for it, in the language of the page.

Runs in the build. Everything is plain HTML and CSS inside the page, so it works without JavaScript.
It makes **no network calls**, sets no cookies and loads nothing from an ad network.

## Usage

Add `"spotlight"` to `plugins`, and describe the banner in `site.config.json`:

```json
"pluginOptions": {
  "spotlight": {
    "show": "lamp",
    "banners": {
      "lamp": {
        "url": "https://lamp.example/?utm_source=blog",
        "title": "Lamp",
        "text": "A desk lamp for your desktop.",
        "button": "Try it free",
        "image": "/media/lamp.png"
      }
    }
  }
}
```

Every post now ends with that banner. It takes its colours from your theme.

To choose the place yourself, write this in a paragraph of its own:

```markdown
[[spotlight:lamp]]
```

A template can say `<!-- spotlight:lamp -->`, for example on a list page. Without a name,
`[[spotlight]]` and `<!-- spotlight -->` take a banner from `show`. A page with a marker gets no
second banner at its end, and `spotlight: false` in a page's frontmatter keeps it free of the
automatic one.

## Options

| Option | Default | Meaning |
| ------ | ------- | ------- |
| `collections` | `["posts"]` | Collections whose pages end with a banner. `[]`: only where a marker stands. |
| `show` | `[]` | The banner to use, or a list. With several, each page keeps one of them, spread over the site. |
| `banners` | `{}` | The banners, by name (lowercase letters, digits, hyphens). |
| `pauseLabel` | `"Pause the animation"` | What a screen reader calls the pause button of an animated banner. |

A banner:

| Field | Meaning |
| ----- | ------- |
| `url`, `title` | Required. The address starts with `https://`, or with `/` for a page on this site. |
| `text`, `button`, `image`, `alt` | Optional. |
| `label` | A line above the banner, such as `"Advertisement"`. |
| `sponsored` | `true` for a paid banner: the link gets `rel="sponsored noopener"`, as search engines ask. |
| `tags` | Use this banner only on pages with one of these tags. |
| `folder` | A folder in your repository with the banner's own look, see below. |
| `animated` | `true` adds a pause button. Use it for motion that lasts longer than five seconds. |
| `words` | More texts for your own `banner.html`, by language. |

If somebody pays you for a banner, set both `label` and `sponsored`. Many countries require the label.

### Languages

Every text, `url`, `image` and `pauseLabel` can be one value, or one for each language of the site. A language
that is missing takes the site's own:

```json
"title": { "en": "Lamp", "de": "Lampe" },
"url": { "en": "https://lamp.example/", "de": "https://lamp.example/de/" }
```

## A banner with its own look

Set `"folder": "banners/lamp"` and put these files there:

| File | |
| ---- | --- |
| `banner.html` | What stands inside the link, in plain's template syntax. Required. |
| `banner.css` | Its styles. Loaded only by pages that show this banner. |
| anything else | Fonts and pictures, published next to `banner.css`. |

```html
<span class="lamp-title">{{ title }}</span>
<span class="lamp-note">{{ words.note }}</span>
<img src="{{ files }}/lamp.svg" alt="">
```

`banner.html` can use `url`, `title`, `text`, `button`, `image`, `alt`, `label`, `language`, `words`
and `files` (the address of the folder). It stands inside a link, so it holds no links or buttons of
its own. A screen reader hears `title`, `text` and `button` instead of what the banner draws, so
let those three say the same as the picture.

For CSS animations, give every element its finished look first and animate from there. When the
visitor has asked their system for less motion, the plugin switches the animations off and that
finished look is what they see.

## Counting clicks

The plugin counts nothing itself. The link carries `data-cta="spotlight-<name>"`, which the built-in
`sales-analytics` plugin counts, and `data-goatcounter-click="spotlight-<name>"`, which GoatCounter
counts. Without those plugins the two attributes do nothing.

## Good to know

- The marker is replaced on the built page. In RSS and in the JSON API it stays as you wrote it.
- Banners are left out when a page is printed.
- Content blockers may hide a banner, as they do with any other.
