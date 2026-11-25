# Font licences

The font files in `../fonts` are the subsetted WOFF2 files shipped in the npm
package `@excalidraw/excalidraw@0.18.1` (`dist/prod/fonts`). They are redistributed
unmodified. The package itself ships no licence files for the fonts, so the
texts here were collected from the fonts and their upstream projects.

| Family | Licence | Copyright | Licence text | Source of the text |
| --- | --- | --- | --- | --- |
| Excalifont | SIL Open Font License 1.1 | Copyright (c) 2024 by Excalidraw | [Excalifont-OFL.txt](./Excalifont-OFL.txt) | name table (ID 0, 7, 13) of the official download https://excalidraw.nyc3.cdn.digitaloceanspaces.com/fonts/Excalifont-Regular.woff2, linked from https://plus.excalidraw.com/excalifont |
| Xiaolai (小赖字体 / Xiaolai SC) | SIL Open Font License 1.1 | Copyright 2020-2024 LXGW; Copyright 2014 Nozomi Seto | [Xiaolai-OFL.txt](./Xiaolai-OFL.txt) | https://github.com/lxgw/kose-font/blob/master/OFL.txt |
| Nunito | SIL Open Font License 1.1 | Copyright 2014 The Nunito Project Authors | [Nunito-OFL.txt](./Nunito-OFL.txt) | https://github.com/googlefonts/nunito/blob/main/OFL.txt |
| Comic Shanns | MIT | Copyright (c) 2018 Shannon Miwa and others (see file) | [ComicShanns-MIT.txt](./ComicShanns-MIT.txt) | name table (ID 0) of the bundled ComicShanns-Regular-*.woff2 |

## What redistribution requires

- **OFL 1.1 (Excalifont, Xiaolai, Nunito):** the fonts may be bundled, embedded
  and redistributed with any software, including commercial software, provided
  each copy contains the copyright notice and the licence text (a stand-alone
  text file is enough). The fonts may not be sold by themselves and must stay
  under the OFL. None of the three declares a Reserved Font Name.
- **MIT (Comic Shanns):** redistribution is permitted provided the copyright
  notice and permission notice are included.

The application ships these notices alongside the font files. SVG exports
that embed a font also carry its notice in the embedded stylesheet.
