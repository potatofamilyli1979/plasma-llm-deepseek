# Bundled desktop driver

The files in this directory are the runtime files from
[PlasmaLLM Desktop Driver](https://github.com/joshuaeroman/plasmallm-desktop-driver)
(GPL-2.0-or-later, see `LICENSE`), bundled so the widget can offer a
one-click local install from **Settings → Tools → Install Driver**.

Upstream revision: `f1537de` ("More documentation updates (#2)").

Files copied:

- `plasmallm-desktop-driver.py`
- `plasmallm-auth-dialog.py`
- `plasmallm-indicator.py`
- `check_deps.sh`
- `requirements.txt`
- `packaging/com.joshuaroman.plasmallm.DesktopDriver.desktop`
- `packaging/systemd/plasmallm-desktop-driver.service`
- `LICENSE`

`install.sh` is local to this repository: it copies those files to
`~/.local/share/plasmallm-desktop-driver`, writes a user unit and enables it.
