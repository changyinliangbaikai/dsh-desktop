# Compatibility builds

The plugin root builds installer `0.11.0` for Harness `0.2.3-alpha.3` on Windows and Linux. Compatibility directories retain the source changes and independent npm locks for installer `0.9.0` on `dsh-v0.2.1-rc.3` and `0.10.0` on `dsh-v0.2.3-alpha.2`.

From the plugin root, prepare a fresh package directory and use its own dependency graph.

```sh
node scripts/materialize-variant.mjs dsh-v0.2.1-rc.3 /path/to/new-directory
cd /path/to/new-directory
npm ci
npm run check
npm pack
```

Desktop checks reproduce the current archive from the plugin root and its npm lock. The Linux packaging gate also materializes and reproduces both retained archives. The Linux installer keeps those bytes at the existing file dependency paths so the official CLI can update an older Profile.
