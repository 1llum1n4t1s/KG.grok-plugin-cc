[English](README.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Português (Brasil)](README.pt-BR.md)

# Grok-Plugin für Claude Code und Codex

Führen Sie Grok Build aus Claude Code oder Codex heraus aus, um Code-Reviews, Repository-Audits, X-Suchen, delegierte Aufgaben und Bilderzeugung durchzuführen. Dieses Projekt ist ein Fork von [openai/codex-plugin-cc](https://github.com/openai/codex-plugin-cc); siehe [NOTICE](NOTICE).

## Voraussetzungen und Installation

Installieren Sie [Grok Build](https://x.ai/cli) (es muss `grok agent stdio` unterstützen; führen Sie bei Bedarf `grok update` aus), melden Sie sich an oder konfigurieren Sie den API-Schlüssel, und installieren Sie Git 2.45 oder neuer (oder einen Git-Build mit rückportiertem `--no-lazy-fetch`). Installieren Sie unter Windows, macOS und Linux Bun 1.5.0 oder neuer; Node.js wird nicht verwendet. Die Grok-Nutzung wird dem verwendeten Konto oder API-Schlüssel berechnet. Die Windows-Helper sind enthalten; Rust oder MSVC werden nicht benötigt. Unter Windows muss `git.exe` im PATH liegen; Umgebungen, die nur `git.cmd` bereitstellen, werden nicht unterstützt.

In Claude Code:

```text
/plugin marketplace add 1llum1n4t1s/KG.grok-plugin-cc
/plugin install grok@kagayoi-grok
```

Für Codex:

```bash
codex plugin marketplace add 1llum1n4t1s/KG.grok-plugin-cc
codex plugin add grok@kagayoi-grok
```

Starten Sie eine neue Codex-Aufgabe, um die Skills zu laden. Installieren Sie in jedem Host separat.

### Updates

Aktivieren Sie die automatische Aktualisierung unter `/plugin` > **Marketplaces** > `kagayoi-grok` (standardmäßig aus) oder führen Sie `claude plugin update grok@kagayoi-grok` aus und anschließend `/reload-plugins`. Führen Sie für Codex `codex plugin marketplace upgrade kagayoi-grok` aus und starten Sie eine neue Aufgabe.

## Befehle

Claude Code stellt `/grok:review`, `/grok:adversarial-review`, `/grok:audit`, `/grok:imagine`, `/grok:video`, `/grok:rescue`, `/grok:status`, `/grok:result`, `/grok:cancel`, `/grok:transfer`, `/grok:x` und `/grok:setup` bereit. In Codex wählen Sie den passenden Skill `grok:source-command-<name>`. Review, Audit und X-Suche sind schreibgeschützt; rescue kann Änderungen anfordern. Führen Sie `/grok:setup` aus, wenn Installation oder Authentifizierung fehlschlägt. `/grok:setup` zeigt außerdem die verfügbaren Modelle, das Standardmodell und das verbleibende Kontingent Ihres Tarifs, sofern Grok es melden kann.

- `/grok:review --scope working-tree` prüft nicht committete Änderungen. Unter Windows benötigen `auto` und `working-tree` einen vollständigen sicheren Snapshot und schlagen ohne ihn fehl. Unter macOS/Linux werden Dateien, die sich nicht sicher lesen lassen, etwa geänderte Git-LFS-Dateien, ausgelassen und im Ergebnis aufgeführt. Verwenden Sie für committete Änderungen `--scope branch` oder `--base <ref>`. Unter Windows kann ein Repository mit Dateien, die Git LFS zugeordnet sind (versioniert oder unversioniert), weder `working-tree` noch `auto` mit nicht committeten Änderungen verwenden; nehmen Sie dort `--scope branch` oder `--base <ref>`.
- `/grok:audit authentication` richtet ein Audit des gesamten Repositorys auf ein Thema aus. `/grok:rescue <task>` delegiert eine Aufgabe. Review, adversariales Review und Audit akzeptieren `--language <BCP 47 tag>` und `--effort <low|medium|high>`.
- `/grok:imagine <description>` kopiert das erzeugte Bild nach `grok-imagine/` im Workspace oder nach `--output <path>` innerhalb davon. Mit `grok login` wird das gemeinsame wöchentliche Nutzungskontingent des Abonnements verwendet. Ist `XAI_API_KEY` gesetzt, stoppt der Befehl, bis `--allow-api-billing` übergeben wird: API-Bilder werden zu xAI-Preisen abgerechnet (ab 0,04 $/Bild für `grok-imagine-image-2.0`).
- `/grok:video --first-frame <path> <description>` erzeugt ein kurzes Video (standardmäßig 8 Sekunden, 720p) und kopiert die MP4-Datei nach `grok-video/` im Arbeitsbereich oder nach `--output <name>` darin. Einstellungen: `--duration <1-15>`, `--resolution <480p|720p>`, `--aspect <1:1|16:9|9:16|4:3|3:4|3:2|2:3>`, `--first-frame`, `--last-frame`; Einzelbilder werden als absolute Pfade innerhalb des Arbeitsbereichs angegeben. Die Abrechnung entspricht `/grok:imagine`, einschließlich `--allow-api-billing`. Es wird nie von selbst neu erzeugt; wenn die Einstellung Zero Data Retention dies ablehnt, ändern Sie sie mit `/privacy` in grok. Mindestens eine der Optionen `--first-frame` / `--last-frame` ist erforderlich.

Der Companion wendet eine schreibgeschützte Berechtigungs-Allowlist an und prüft die Pfade von ACP-Dateianfragen; ausdrücklich angeforderte Schreibaufgaben können den Workspace ändern. Er ist keine Betriebssystem-Sandbox und garantiert keine vollständige Zugriffsisolierung, auch nicht über Symlinks. Prüfen Sie die Ausgabe und die Änderungen von Grok, bevor Sie sich darauf verlassen.

Repositorys, die git-crypt oder einen eigenen Git-Filter verwenden oder Spuren davon zeigen (in Attributen, Verlauf, lokalen Git-Einstellungen, Submodulen oder inneren Repositorys), werden nicht geprüft; es gibt keine Option, dies zu umgehen. Repositorys, die nur Git LFS verwenden, können geprüft werden. Ein Repository, in dem nirgends eine Spur geblieben ist, lässt sich nicht erkennen. Die Prüfung beim Beenden lässt Claude anhalten und meldet, dass sie nicht ausgeführt wurde.

### Hintergrundausführung, Fortsetzen und Übergabe

- Aufrufe laufen im Vordergrund und liefern ihr Ergebnis direkt zurück. Mit `--background` geben Review, adversariales Review, Audit und rescue sofort eine Job-ID zurück. `/grok:status [job-id]` zeigt den Fortschritt (`--wait` wartet auf das Ende des Jobs), `/grok:result [job-id]` zeigt die Antwort, und `/grok:cancel [job-id]` beendet den Job. Ausführungen im Vordergrund werden ebenfalls aufgeführt.
- `/grok:rescue --resume [job-id] <task>` setzt eine frühere rescue-Aufgabe desselben Repositorys in ihrer Grok-Sitzung fort; `--fresh` beginnt eine neue. Die Erlaubnis zum Bearbeiten wird nicht aus dem früheren Lauf übernommen.
- `/grok:transfer [--source <claude-jsonl>]` (nur Claude Code) übergibt die aktuelle Claude-Unterhaltung an eine neue Grok-Sitzung und zeigt den Befehl `grok --resume <session-id>`, mit dem Sie sie fortsetzen. Was Sie und Claude geschrieben haben, wird an xAI gesendet; Ein- und Ausgaben von Tools, Denkschritte und Nachrichten von Sub-Agenten werden weggelassen. Es können nur Aufzeichnungen unter `~/.claude/projects` verwendet werden. Setzen Sie Pfade mit Leerzeichen in einfache Anführungszeichen.
- `/grok:setup --enable-review-gate` (nur Claude Code) lässt Grok den letzten Arbeitsschritt prüfen, sobald Claude in diesem Repository anhält. Findet Grok ein Problem, arbeitet Claude einmal weiter, um es zu beheben. Die Funktion ist standardmäßig ausgeschaltet, und jede Prüfung verbraucht Grok-Kontingent. Mit `--disable-review-gate` schalten Sie sie wieder aus.
- Job-Aufzeichnungen liegen außerhalb des Repositorys im Datenverzeichnis des Plugins, höchstens 50 pro Repository. Sie enthalten die Antwort und die ersten 96 Zeichen der Anfrage. Wenn eine Claude-Code-Sitzung endet, werden ihre laufenden Jobs beendet und ihre Aufzeichnungen gelöscht.

## MCP-Server

MCP-Clients, die keine Plugins laden können, und Gateways wie Toolport können den mitgelieferten stdio-Server verwenden. Klonen Sie es mit `git clone https://github.com/1llum1n4t1s/KG.grok-plugin-cc` und ersetzen Sie `<plugin-root>` durch den absoluten Pfad von `plugins/grok` im Klon; aktualisieren Sie mit `git pull`. Verweisen Sie nicht auf den Plugin-Cache des Hosts, dessen Pfad sich mit jeder Version ändert.

```json
{
  "command": "bun",
  "args": ["--config=<plugin-root>/config/bunfig.toml", "--no-env-file", "<plugin-root>/scripts/grok-mcp.mjs"]
}
```

Er stellt `review`, `adversarial_review`, `audit`, `x_search`, `rescue`, `imagine`, `video` und `setup` bereit. `cwd` muss ein absoluter Pfad sein. `rescue` bearbeitet Dateien nur mit `write: true`; `imagine` und `video` speichern Dateien innerhalb von `cwd`; die übrigen sind schreibgeschützt. In Claude Code und Codex genügt das Plugin selbst.

Setzen Sie das Anfrage-Timeout des Clients auf mindestens 600 Sekunden. Der Server beendet einen Lauf nach 590 Sekunden; ändern Sie dies mit `GROK_MCP_TIMEOUT_SECONDS` und bleiben Sie mindestens 10 Sekunden unter dem Limit des Clients, damit das Ergebnis eines gestoppten Laufs noch ankommt.

## Anzeigesprache

Die Meldungen des Companions folgen `GROK_PLUGIN_LANGUAGE`, dann `LC_ALL`, `LC_MESSAGES`, `LANG`, der Systemsprache und schließlich Englisch (`ja`, `en`, `zh-CN`, `zh-TW`, `ko`, `es`, `fr`, `de`, `pt-BR`). `--language` ist davon getrennt: Es legt die Sprache des Review-Texts von Grok fest.

## Fehlerbehebung

- HTTP 402 mit `usage balance exhausted`: Das Nutzungsguthaben von Grok Build (geteilt mit der Bilderzeugung des Abonnements) ist aufgebraucht; versuchen Sie es nach der Wiederherstellung erneut.
- Wenn die Bildwerkzeuge ein SuperGrok-Abonnement benötigen, verwenden Sie einen Tarif mit Imagine oder einen API-Schlüssel mit `--allow-api-billing`.
- Ein Timeout, eine Berechtigungsverweigerung, ein unvollständiges Review oder ein unbestätigter Agent-Stopp ist ein fehlgeschlagener Aufruf; behandeln Sie Teilausgaben nicht als vollständig.
- Referenzbilder: `--image <path>` (wiederholbar) übergibt eine PNG-, JPEG- oder WebP-Datei zum Bearbeiten oder als Referenz. Die Datei darf außerhalb des Repositorys liegen und wird nicht verändert. Beim Bearbeiten eines einzelnen Bildes bleibt dessen Seitenverhältnis erhalten.
- Bildmodelle: `--image-model <id>` (`GROK_PLUGIN_IMAGE_MODEL`) und für Bearbeitungen `--image-edit-model <id>` (`GROK_PLUGIN_IMAGE_EDIT_MODEL`). Der Standard ist `grok-imagine-image-2.0`, sofern Sie nicht selbst `GROK_IMAGE_GEN_MODEL_OVERRIDE` / `GROK_IMAGE_EDIT_MODEL_OVERRIDE` setzen. Übergeben Sie `auto`, damit Grok wählt. `--effort` legt die Reasoning-Tiefe des Chats fest, nicht die Bildqualität.
- In schreibgeschützten Reviews und Aufgaben werden Python, Node.js, Bun und Shell-Wrapper abgelehnt; verwenden Sie die integrierten Dateiwerkzeuge, um Belege zu prüfen.

Informationen zu Source-Builds und Validierung finden Sie unter [Entwicklung](CONTRIBUTING.md#english). Die Laufzeitstruktur ist in [DESIGN.md](DESIGN.md) beschrieben.
