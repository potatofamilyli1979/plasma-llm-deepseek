#!/usr/bin/env bash
# Install/enable the bundled PlasmaLLM Desktop Driver as a user service.
# SPDX-FileCopyrightText: 2026 Joshua Roman
# SPDX-License-Identifier: GPL-2.0-or-later
set -euo pipefail

BUNDLE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
DEST="$DATA_HOME/plasmallm-desktop-driver"
SERVICE_DIR="$CONFIG_HOME/systemd/user"
SERVICE_NAME="plasmallm-desktop-driver.service"

# Check first so a missing Python/GStreamer dependency does not leave a
# half-installed service behind.
bash "$BUNDLE/check_deps.sh"

install -d "$DEST"
install -m 755 "$BUNDLE/plasmallm-desktop-driver.py" "$DEST/"
install -m 755 "$BUNDLE/plasmallm-auth-dialog.py" "$DEST/"
install -m 755 "$BUNDLE/plasmallm-indicator.py" "$DEST/"
install -m 755 "$BUNDLE/check_deps.sh" "$DEST/"
install -m 644 "$BUNDLE/requirements.txt" "$DEST/"
install -m 644 "$BUNDLE/LICENSE" "$DEST/"

PYTHON_EXEC="$(command -v python3)"

install -d "$SERVICE_DIR"
cat > "$SERVICE_DIR/$SERVICE_NAME" <<EOF
[Unit]
Description=PlasmaLLM Desktop Driver Daemon
After=graphical-session.target
PartOf=graphical-session.target

[Service]
ExecStart=$PYTHON_EXEC "$DEST/plasmallm-desktop-driver.py"
Restart=on-failure
RestartSec=5s

[Install]
WantedBy=graphical-session.target
EOF

install -d "$DATA_HOME/applications"
cat > "$DATA_HOME/applications/com.joshuaroman.plasmallm.DesktopDriver.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=PlasmaLLM Desktop Driver
Exec=$PYTHON_EXEC "$DEST/plasmallm-desktop-driver.py"
Icon=plasmallm
NoDisplay=true
EOF

systemctl --user daemon-reload
systemctl --user enable --now "$SERVICE_NAME"
echo "PlasmaLLM Desktop Driver installed and started."
