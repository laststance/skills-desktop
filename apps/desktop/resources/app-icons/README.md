# App icons

The 21 icons a user can choose in Settings → Appearance. The list and its order are in
`APP_ICON_DEFINITIONS` (`src/shared/constants.ts`); the file name is the id.

`default.png` comes from `resources/icon.png`. The other 20 pictures were generated with
the model `gemini-nano-banana-3` on 2026-12-30 and chosen by the owner. The sources are
in [issue #510](https://github.com/laststance/skills-desktop/issues/510).

## Files

- `<id>.png`, here: 512 × 512. The picture is 412 × 412 in the middle with a transparent
  margin (824 of 1024), so the icon is as large as its neighbours in the Dock. The app
  and its Dock plug-in read these files, and the app gives Finder the same ones.
- `<id>.webp`, in `src/renderer/settings/appIcons/thumbnails/`: 160 × 160, no margin. The
  picker in Settings shows them.

`appIconImages.test.ts` checks that both exist for every id, with the right size.

## Conversion

Needs ImageMagick. `$SRC` is the source image and `$ID` the icon id.

```bash
magick "$SRC" -alpha off -resize 412x412 \( -size 412x412 xc:black -fill white -draw "roundrectangle 0,0,411,411,93,93" \) \
  -alpha off -compose CopyOpacity -composite -compose over -background none -gravity center -extent 512x512 -strip "PNG32:$ID.png"
magick "$SRC" -alpha off -resize 160x160 \( -size 160x160 xc:black -fill white -draw "roundrectangle 0,0,159,159,36,36" \) \
  -alpha off -compose CopyOpacity -composite -strip -quality 82 "$ID.webp"
```
