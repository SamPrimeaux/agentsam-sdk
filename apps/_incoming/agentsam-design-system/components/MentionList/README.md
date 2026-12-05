`MentionList` is the list that opens above the composer when you type `@`.

Each row is a 32px plugin tile, the name, and a quiet right-hand tag (`Plugin`). Arrow keys move, Enter picks, hover follows the pointer. The six built-in rows come from `PLUGINS`; pass `items` for your own. `base` prefixes the icon paths if the assets are served elsewhere. It sits in a `bg-elevated` card with the hairline shadow, same as Menu, so it reads on both themes.
