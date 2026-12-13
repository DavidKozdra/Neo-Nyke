# Credits delivery images

Credits images use `data-src` in `index.html` and load when the credits panel
opens. They are optional PWA media, so initial installation does not fetch them.

Keep original photographs/source images for future edits. When a PNG or JPEG in
this directory has a same-name WebP sibling, the precache generator excludes the
source image and includes the WebP delivery image. Page references should use
the delivery image too.

`smudge.webp` preserves the full photo at 216 × 287 pixels, enough for the
72 × 72 credits avatar at up to 3× display density. Regenerate with ImageMagick:

```sh
magick assets/credits-images/smudge.jpg -auto-orient -resize '216x216^' -strip -quality 82 -define webp:method=6 assets/credits-images/smudge.webp
npm run precache
```
