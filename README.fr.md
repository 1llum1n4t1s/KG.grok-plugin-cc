[English](README.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Português (Brasil)](README.pt-BR.md)

# Plugin Grok pour Claude Code et Codex

Exécutez Grok Build depuis Claude Code ou Codex pour des revues de code, des audits de dépôt, des recherches sur X, des tâches déléguées et la génération d'images. Ce projet est un fork de [openai/codex-plugin-cc](https://github.com/openai/codex-plugin-cc) ; voir [NOTICE](NOTICE).

## Prérequis et installation

Installez [Grok Build](https://x.ai/cli) (il doit prendre en charge `grok agent stdio` ; exécutez `grok update` si nécessaire), connectez-vous ou configurez sa clé d'API, puis installez Git 2.45 ou version ultérieure (ou une build de Git avec `--no-lazy-fetch` rétroporté). Sous Windows, macOS et Linux, installez Bun 1.5.0 ou version ultérieure ; Node.js n'est pas utilisé. L'utilisation de Grok est facturée au compte ou à la clé d'API utilisés. Les helpers Windows sont fournis ; ni Rust ni MSVC ne sont nécessaires.

Dans Claude Code :

```text
/plugin marketplace add 1llum1n4t1s/KG.grok-plugin-cc
/plugin install grok@kagayoi-grok
```

Pour Codex :

```bash
codex plugin marketplace add 1llum1n4t1s/KG.grok-plugin-cc
codex plugin add grok@kagayoi-grok
```

Démarrez une nouvelle tâche Codex pour charger ses skills. Installez séparément dans chaque hôte.

### Mises à jour

Activez la mise à jour automatique dans `/plugin` > **Marketplaces** > `kagayoi-grok` (désactivée par défaut), ou exécutez `claude plugin update grok@kagayoi-grok`, puis `/reload-plugins`. Pour Codex, exécutez `codex plugin marketplace upgrade kagayoi-grok` et démarrez une nouvelle tâche.

## Commandes

Claude Code expose `/grok:review`, `/grok:adversarial-review`, `/grok:audit`, `/grok:imagine`, `/grok:video`, `/grok:rescue`, `/grok:x` et `/grok:setup`. Dans Codex, sélectionnez la skill `grok:source-command-<name>` correspondante. La revue, l'audit et la recherche sur X sont en lecture seule ; rescue peut demander des modifications. Exécutez `/grok:setup` lorsque l'installation ou l'authentification échoue. `/grok:setup` affiche aussi les modèles disponibles, le modèle par défaut et l'utilisation restante du forfait lorsque Grok peut la communiquer.

- `/grok:review --scope working-tree` passe en revue les changements locaux sous Windows (`auto` et `working-tree` exigent un instantané sûr complet et échouent sans lui). Sous macOS/Linux, utilisez `--scope branch` ou `--base <ref>` pour les changements validés ; les changements non validés sont exclus du diff.
- `/grok:audit authentication` cible un audit de l'ensemble du dépôt. `/grok:rescue <task>` délègue une tâche. La revue, la revue adversariale et l'audit acceptent `--language <BCP 47 tag>` et `--effort <low|medium|high>`.
- `/grok:imagine <description>` copie l'image générée dans `grok-imagine/` de l'espace de travail, ou dans `--output <path>` à l'intérieur de celui-ci. Avec `grok login`, elle utilise le quota d'utilisation hebdomadaire partagé de l'abonnement. Lorsque `XAI_API_KEY` est définie, la commande s'arrête tant que `--allow-api-billing` n'est pas fourni : les images par API sont facturées aux tarifs xAI (à partir de 0,04 $ par image pour `grok-imagine-image-2.0`).
- `/grok:video --first-frame <path> <description>` génère une courte vidéo (8 secondes et 720p par défaut) et copie le MP4 dans `grok-video/` de l'espace de travail, ou vers `--output <name>` à l'intérieur de celui-ci. Réglages : `--duration <1-15>`, `--resolution <480p|720p>`, `--aspect <1:1|16:9|9:16|4:3|3:4|3:2|2:3>`, `--first-frame`, `--last-frame` ; les images clés sont des chemins absolus dans l'espace de travail. La facturation suit `/grok:imagine`, y compris `--allow-api-billing`. La commande ne régénère jamais d'elle-même ; si le réglage Zero Data Retention la refuse, modifiez-le avec `/privacy` dans grok. Au moins l'une des options `--first-frame` / `--last-frame` est obligatoire.

Chaque invocation lance une nouvelle session Grok au premier plan et renvoie directement son résultat ; poursuivez une conversation dans Grok lui-même. Les revues automatiques et les anciennes commandes status, result, cancel et de reprise de tâche ne sont pas prises en charge.

Le companion applique une liste d'autorisations en lecture seule et vérifie les chemins des requêtes de fichiers ACP ; les tâches d'écriture demandées explicitement peuvent modifier l'espace de travail. Ce n'est pas un bac à sable du système d'exploitation et il ne garantit pas une isolation complète des accès, y compris via des liens symboliques. Examinez la sortie et les modifications de Grok avant de vous y fier.

## Serveur MCP

Les clients MCP qui ne peuvent pas charger de plugins et les passerelles comme Toolport peuvent utiliser le serveur stdio fourni. Clonez-le avec `git clone https://github.com/1llum1n4t1s/KG.grok-plugin-cc` et remplacez `<plugin-root>` par le chemin absolu de `plugins/grok` dans le clone ; mettez à jour avec `git pull`. N'utilisez pas le cache de plugins de l'hôte, dont le chemin change à chaque version.

```json
{
  "command": "bun",
  "args": ["--config=<plugin-root>/config/bunfig.toml", "--no-env-file", "<plugin-root>/scripts/grok-mcp.mjs"]
}
```

Il fournit `review`, `adversarial_review`, `audit`, `x_search`, `rescue`, `imagine`, `video` et `setup`. `cwd` doit être un chemin absolu. `rescue` ne modifie des fichiers qu'avec `write: true` ; `imagine` et `video` enregistrent leurs fichiers dans `cwd` ; les autres sont en lecture seule. Dans Claude Code et Codex, le plugin suffit.

Réglez le délai d'expiration des requêtes du client sur au moins 600 secondes. Le serveur arrête l'exécution après 590 secondes ; modifiez cette durée avec `GROK_MCP_TIMEOUT_SECONDS`, en restant au moins 10 secondes sous la limite du client, afin que le résultat d'une exécution arrêtée puisse encore arriver.

## Langue d'affichage

Les messages du companion suivent `GROK_PLUGIN_LANGUAGE`, puis `LC_ALL`, `LC_MESSAGES`, `LANG`, la langue du système, puis l'anglais (`ja`, `en`, `zh-CN`, `zh-TW`, `ko`, `es`, `fr`, `de`, `pt-BR`). `--language` est distinct : il définit la langue du texte de revue de Grok.

## Dépannage

- HTTP 402 avec `usage balance exhausted` : le solde d'utilisation de Grok Build (partagé avec la génération d'images de l'abonnement) est épuisé ; réessayez après sa reconstitution.
- Si les outils d'image exigent un abonnement SuperGrok, utilisez une offre incluant Imagine, ou une clé d'API avec `--allow-api-billing`.
- Un délai dépassé, un refus de permission, une revue incomplète ou un arrêt d'agent non confirmé constituent une invocation échouée ; ne considérez pas une sortie partielle comme complète.
- Images de référence : `--image <path>` (répétable) transmet un fichier PNG, JPEG ou WebP à modifier ou à utiliser comme référence. Le fichier peut se trouver hors du dépôt et n'est pas modifié. La modification d'une seule image conserve son format d'image.
- Modèles d'image : `--image-model <id>` (`GROK_PLUGIN_IMAGE_MODEL`) et, pour les modifications, `--image-edit-model <id>` (`GROK_PLUGIN_IMAGE_EDIT_MODEL`). La valeur par défaut est `grok-imagine-image-2.0`, sauf si vous définissez vous-même `GROK_IMAGE_GEN_MODEL_OVERRIDE` / `GROK_IMAGE_EDIT_MODEL_OVERRIDE`. Passez `auto` pour laisser Grok choisir. `--effort` définit la profondeur de raisonnement du chat, et non la qualité de l'image.
- Dans les revues et tâches en lecture seule, Python, Node.js, Bun et les wrappers de shell sont refusés ; utilisez les outils de fichiers intégrés pour inspecter les preuves.

Pour les builds depuis les sources et la validation, voir [Développement](CONTRIBUTING.md#english). La structure d'exécution est décrite dans [DESIGN.md](DESIGN.md).
