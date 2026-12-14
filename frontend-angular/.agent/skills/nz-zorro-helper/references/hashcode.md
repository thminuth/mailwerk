# HashCode

## When To Use

The hash code component is styled for 64-bit design, and if the data given is less than or more than 64-bit, it may
bring some differences in presentation.

## API

### nz-hash-code

| Property     | Description                                         | Type                                        | Default      |
| ------------ | --------------------------------------------------- | ------------------------------------------- | ------------ |
| `[nzValue]`  | The value of the hash code                          | `string`                                    | -            |
| `[nzTitle]`  | Description of the content in the upper left corner | `string`                                    | `'HashCode'` |
| `[nzLogo]`   | Display in the upper right corner                   | `TemplateRef<void> \| string`               | -            |
| `[nzMode]`   | Demonstration Mode                                  | `'single' \| 'double' \| 'strip' \| 'rect'` | `'double'`   |
| `[nzType]`   | style                                               | `'default' \| 'primary'`                    | `'primary'`  |
| `(nzOnCopy)` | Clicking the Copy callback                          | `EventEmitter<string>`                      | -            |

---