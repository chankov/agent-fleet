# Agent Fleet brand assets

![Agent Fleet](agent-fleet-logo-dark-v2.png)

The fleet emblem represents specialist agents moving in one shared direction.
The project slogan is **Many agents. One direction.**

| Asset | Use |
| --- | --- |
| [Dark logo, v2](agent-fleet-logo-dark-v2.png) | Default for documentation, GitHub, npm and the Pi package gallery: the fleet emblem over the `$ Agent Fleet` terminal wordmark. The opaque dark background keeps it readable in light and dark page themes. |
| [Logo on white, v1](agent-fleet-logo-white-v1.png) | Previous default, with the slogan. Kept because the READMEs of earlier published versions link to it. |
| [Transparent logo, v1](agent-fleet-logo-v1.png) | Previous logo for layouts with a controlled light background. |

The v2 PNG is 1254 × 1254 pixels (1:1); the v1 PNGs are 2172 × 724 (3:1).
Preserve the aspect ratio and clear space, and show the wordmark at a readable
size.

## Distribution

The root README and installation guides use this absolute public image URL:

```text
https://raw.githubusercontent.com/chankov/agent-fleet/main/docs/assets/branding/agent-fleet-logo-dark-v2.png
```

An absolute URL avoids depending on the host page's relative URL resolution.
The same URL is stored in `package.json#pi.image`, the
[Pi gallery preview field](https://pi.dev/docs/latest/packages#gallery-metadata).
The PNGs and this usage guide are included in the npm package through
`package.json#files`; generation prompts stay in the source repository.

When changing the public logo, add a new versioned filename and update all
consumers together. Push the image to `main` before publishing the package so
the URL resolves. Publish a new package version to update npm's README and Pi's
package metadata, then check the live pages after their caches refresh.
