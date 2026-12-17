# ast-grep CLI 0.51.4

These executables are the unmodified `package/ast-grep` members of the official npm archives below. Neither npm nor a separate ast-grep installation is needed to run them. The Linux build requires glibc 2.34 or newer and `libgcc_s.so.1`. The Apple Silicon build targets macOS 11 or newer.

| npm archive | Archive bytes | Executable bytes | npm `dist.integrity` |
| --- | ---: | ---: | --- |
| [@ast-grep/cli-linux-x64-gnu](https://registry.npmjs.org/@ast-grep/cli-linux-x64-gnu/-/cli-linux-x64-gnu-0.51.4.tgz) | 9,264,777 | 58,187,544 | `sha512-dWRpL4D0prxUsI8EeIl6UhycdooMkOybGPkOU2FjzSkWBWAJzUwM8zMM4j0HxaJSjsnjDQZpB5yhC2/s++eZZw==` |
| [@ast-grep/cli-darwin-arm64](https://registry.npmjs.org/@ast-grep/cli-darwin-arm64/-/cli-darwin-arm64-0.51.4.tgz) | 9,105,653 | 56,497,776 | `sha512-/klHzn3HzYzMj0bNNbSeeWpb9smLIrUnFY2BP6nZ3hxqIqYE49MxYmoGy4u7uB0DLQuT0Yx0pcf0spbVTGQMfg==` |

Executable SHA-256 (also checked against `ast-grep` in the [GitHub release](https://github.com/ast-grep/ast-grep/releases/tag/0.51.4) archives `app-x86_64-unknown-linux-gnu.zip` and `app-aarch64-apple-darwin.zip`):

```text
5ceda19837666c23f196d802402e17d13ce5b1bc9af3a9fb0d6e5cb8f96568b4  ast-grep.linux-x64-gnu
273448fb8a2e3d1df8c41e91be5906ae3613b57fb4eaf010cd387c2c7935cf56  ast-grep.darwin-arm64
```

## Updating

1. For each platform, fetch `https://registry.npmjs.org/@ast-grep%2fcli-PLATFORM/VERSION`. Verify npm's ECDSA/SHA-256 signature on the exact string `<package>@<version>:<dist.integrity>` against the matching [registry key](https://registry.npmjs.org/-/npm/v1/keys). Both archives above were signed with `SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U`.
2. Download `dist.tarball` and compare `openssl dgst -sha512 -binary ARCHIVE | openssl base64 -A` with the value after `sha512-` before extracting. Use `tar -xOf ARCHIVE package/ast-grep > ast-grep.PLATFORM` and `chmod 755 ast-grep.PLATFORM`. Do not strip or re-sign the binaries.
3. Update the sizes and hashes here and the SHA-256 pins in the [extension](../../extensions/lib/ast.ts). Check `--version` and run the AST tests on each host.
4. Refresh [LICENSE](LICENSE) from the release's `gitHead` ([this version](https://github.com/ast-grep/ast-grep/tree/b4e26d34ab208745f5af446b287c6939d6c59b9c)) and [THIRD-PARTY.txt](THIRD-PARTY.txt) from the union of `cargo tree --locked -p ast-grep -e normal --target TARGET` for `x86_64-unknown-linux-gnu` and `aarch64-apple-darwin`. Group matching notices, choosing MIT when available. Check embedded notices too, including ICU headers and Unicode data. Where a crate omits its license file, use its upstream repository at the commit in `.cargo_vcs_info.json`. The [Rust standard library](https://github.com/rust-lang/rust/tree/20ddd01716a87c0fcf06ae4752d85a4abc15bcdf/library) version is identified by the `/rustc/` paths in both binaries.

The unmodified source of **option-ext 0.2.0** is [available here under MPL-2.0](https://static.crates.io/crates/option-ext/option-ext-0.2.0.crate) (a gzip-compressed tar archive). Its license is included in `THIRD-PARTY.txt`.
