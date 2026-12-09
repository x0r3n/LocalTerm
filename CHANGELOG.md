# LocalTerm changelog

## Upload progress in Browse files (1.8.15)

- Uploads started from a terminal tab’s **Browse files** dialog show the file name, percentage, and transfer speed. The dialog confirms when the upload finishes.

## Resizable split terminals (1.8.14)

- Drag the divider between terminals to resize columns or rows, including in custom layouts.
- Pane sizes are kept when switching between workspace tabs during the current session.

## Terminal keyword highlighting (1.8.13)

- Open **Vault settings → Keyword highlighting** and enable it to color errors, warnings, OK, info, debug, and IP or MAC addresses in terminal output.
- Choose a color for each category, or use **Add keyword** to set a color for a custom word or phrase.
- Settings are stored in the encrypted vault and apply to open terminals when saved. Copied text and terminal logs retain the original text. Highlighting is off by default and applies to the normal terminal screen.

## Terminal controls and macOS updater cleanup (1.8.12)

- Filter **Terminal logs** by host name.
- **Return to session** is available immediately when opening SFTP from a terminal.
- Use **⌘+/⌘−/⌘0** on macOS or **Ctrl+/Ctrl−/Ctrl+0** on Windows to change or reset the focused terminal’s font size independently.
- The macOS updater removes the backup it created once the updated window loads. An upgrade initiated from an older updater may still leave a backup.

## SFTP shortcut and transfer progress (1.8.11)

- Open the two-pane SFTP browser from the terminal bar, between **Workspace** and the terminal tabs. **Return to session** brings you back to the open terminal.
- Uploads and downloads display the active file’s percentage and transfer speed. For a batch, the indicator also shows the current file number.

## Compact cards and aligned terminal logs (1.8.10)

- Keys and Port forwarding use the same compact cards as Hosts.
- Double-click a host card to connect, or use its **Connect** button.
- Terminal logs align the date, host, user, and **Delete** action in consistent columns.

## Compact SFTP host controls (1.8.9)

The SFTP host search, host selector, and Connect button now share a compact row, leaving more space for the file list.

## Terminal background (1.8.8)

The space below the last full terminal row now uses the selected theme background, including in split panes.

## Terminal sizing and update progress (1.8.7)

Terminal panes fit full rows when resizing the window, including split layouts. After selecting **Update now**, a progress indicator shows the download percentage, verification, installation preparation, and restart.

## SSH keepalive (1.8.6)

For an SSH server that repeatedly disconnects with the default keepalive, open **Hosts → Edit**, select **SSH keepalive → Off**, then save and reconnect. The setting applies to that host, including when it is used as a jump host. The default sends a probe every 15 seconds.

## Tab reordering (1.8.5)

Drag a terminal tab left or right in the top tab bar and release it before or after another tab. A green insertion marker shows its destination. Workspace and new-host picker tabs can also be reordered. Connections and split layouts stay open, and the order is retained while the vault is unlocked. Dragging onto a terminal pane still creates a split; hover over a Workspace tab to reveal its panes. Press Escape to cancel.

## macOS local network access (1.8.4)

The macOS build includes a local network usage description and distinct executable UUIDs. Allow LocalTerm under Privacy & Security → Local Network when prompted. The build is ad hoc signed; it is not notarized. The local network connection was confirmed by the user.

## Local encrypted logs (1.8.1)

Terminal logs are encrypted in the local application data folder. The encryption key is stored in the vault. Existing vault logs are migrated on first use. Delete individual or all logs, or export and restore an encrypted archive from Terminal logs. The archive requires the same vault key; retain a backup of the vault. Logs stay local to each computer.

## Compact terminal bar and logs (1.8.0)

Terminals use a single top tab bar with Workspace on the left. Right-click a tab for Layout, Duplicate, Close terminal, Browse files and Lock vault. Terminal logs appears below Port forwarding in the sidebar. Select a recent session to read its output. Vault settings controls the number of lines retained per terminal (default 2000, range 100–10000). Logs are saved in a separate encrypted file in the local application data folder every few seconds and when closing a terminal. Up to 50 sessions and 4 MB of log text are retained. An unexpected shutdown may lose the last few seconds.
