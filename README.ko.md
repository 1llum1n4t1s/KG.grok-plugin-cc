[English](README.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Português (Brasil)](README.pt-BR.md)

# Claude Code 및 Codex용 Grok 플러그인

Claude Code 또는 Codex에서 Grok Build를 실행하여 코드 리뷰, 저장소 감사, X 검색, 위임 작업, 이미지 생성을 수행합니다. 이 프로젝트는 [openai/codex-plugin-cc](https://github.com/openai/codex-plugin-cc)의 포크이며, 자세한 내용은 [NOTICE](NOTICE)를 참조하십시오.

## 요구 사항 및 설치

[Grok Build](https://x.ai/cli)를 설치하고(`grok agent stdio`를 지원해야 하며, 필요하면 `grok update`를 실행하십시오), 로그인하거나 API 키를 설정한 다음 Git 2.45 이상(또는 `--no-lazy-fetch`가 백포트된 Git 빌드)을 설치하십시오. Windows, macOS, Linux에서는 Bun 1.5.0 이상을 설치하십시오. Node.js는 사용하지 않습니다. Grok 사용 요금은 사용한 계정 또는 API 키에 청구됩니다. Windows helper는 번들되어 있으므로 Rust나 MSVC가 필요하지 않습니다. Windows 에서는 PATH 에 `git.exe` 가 있어야 합니다. `git.cmd` 만 있는 환경은 지원하지 않습니다.

Claude Code에서:

```text
/plugin marketplace add 1llum1n4t1s/KG.grok-plugin-cc
/plugin install grok@kagayoi-grok
```

Codex에서:

```bash
codex plugin marketplace add 1llum1n4t1s/KG.grok-plugin-cc
codex plugin add grok@kagayoi-grok
```

새 Codex 작업을 시작하여 skills를 불러오십시오. 각 호스트에 별도로 설치하십시오.

### 업데이트

`/plugin` > **Marketplaces** > `kagayoi-grok`에서 자동 업데이트를 활성화하거나(기본값은 꺼짐) `claude plugin update grok@kagayoi-grok`를 실행한 다음 `/reload-plugins`를 실행하십시오. Codex에서는 `codex plugin marketplace upgrade kagayoi-grok`를 실행하고 새 작업을 시작하십시오.

## 명령어

Claude Code는 `/grok:review`, `/grok:adversarial-review`, `/grok:audit`, `/grok:imagine`, `/grok:video`, `/grok:rescue`, `/grok:status`, `/grok:result`, `/grok:cancel`, `/grok:transfer`, `/grok:x`, `/grok:setup`을 제공합니다. Codex에서는 해당하는 `grok:source-command-<name>` skill을 선택하십시오. 리뷰, 감사, X 검색은 읽기 전용이며, rescue는 편집을 요청할 수 있습니다. 설치 또는 인증에 실패하면 `/grok:setup`을 실행하십시오. `/grok:setup`은 사용 가능한 모델, 기본 모델, 그리고 Grok이 알려 줄 수 있는 경우 요금제의 남은 사용량도 표시합니다.

- `/grok:review --scope working-tree`는 커밋되지 않은 변경 사항을 리뷰합니다. Windows에서 `auto`와 `working-tree`는 완전하고 안전한 스냅샷이 필요하며, 없으면 실패합니다. macOS/Linux에서는 수정한 Git LFS 파일처럼 안전하게 읽을 수 없는 파일을 제외하고 결과에 목록으로 표시합니다. 커밋된 변경 사항에는 `--scope branch` 또는 `--base <ref>`를 사용하십시오. Windows에서는 Git LFS에 지정된 파일(추적·미추적)이 있는 저장소에서 `working-tree`와, 커밋되지 않은 변경 사항이 있을 때의 `auto`를 사용할 수 없습니다. `--scope branch` 또는 `--base <ref>`를 사용하십시오.
- `/grok:audit authentication`은 저장소 전체 감사의 초점을 좁힙니다. `/grok:rescue <task>`는 작업을 위임합니다. 리뷰, 적대적 리뷰, 감사는 `--language <BCP 47 tag>`와 `--effort <low|medium|high>`를 받습니다.
- `/grok:imagine <description>`은 생성된 이미지를 워크스페이스의 `grok-imagine/` 또는 워크스페이스 내부의 `--output <path>`로 복사합니다. `grok login`을 사용하면 구독의 공유 주간 사용량 풀을 사용합니다. `XAI_API_KEY`가 설정되어 있으면 `--allow-api-billing`을 전달할 때까지 중단됩니다. API 이미지는 xAI 요금으로 청구됩니다(`grok-imagine-image-2.0`은 이미지당 $0.04부터).
- `/grok:video --first-frame <path> <description>`는 짧은 동영상 1개(기본 8초, 720p)를 생성해 MP4를 작업 공간의 `grok-video/` 또는 작업 공간 안의 `--output <name>`에 복사합니다. `--duration <1-15>`, `--resolution <480p|720p>`, `--aspect <1:1|16:9|9:16|4:3|3:4|3:2|2:3>`, `--first-frame`, `--last-frame`로 설정하며, 프레임 이미지는 작업 공간 안 파일의 절대 경로입니다. 과금 방식은 `--allow-api-billing`을 포함해 `/grok:imagine`과 같습니다. 자동으로 다시 생성하지 않습니다. Zero Data Retention 설정 때문에 거부되면 grok에서 `/privacy`로 변경하세요. `--first-frame`과 `--last-frame` 중 하나는 필수입니다.

companion은 읽기 전용 권한 허용 목록을 적용하고 ACP 파일 요청 경로를 검사합니다. 명시적으로 요청한 쓰기 작업은 워크스페이스를 수정할 수 있습니다. OS 샌드박스가 아니며, 심볼릭 링크를 통한 접근을 포함해 완전한 접근 격리를 보장하지 않습니다. Grok의 출력과 변경 사항을 검토한 후에 사용하십시오.

git-crypt나 자체 git filter를 사용하거나 사용한 흔적(속성, 기록, 로컬 git 설정, 서브모듈, 내부 저장소)이 있는 저장소는 리뷰하지 않으며, 이를 우회하는 옵션은 없습니다. Git LFS만 사용하는 저장소는 리뷰할 수 있습니다. 흔적이 어디에도 남아 있지 않은 저장소는 구별할 수 없습니다. 종료 시 리뷰는 Claude가 멈추도록 허용하고 리뷰하지 않았음을 표시합니다.

### 백그라운드 실행, 재개, 인계

- 기본적으로 포그라운드에서 실행하고 결과를 직접 반환합니다. 리뷰, 적대적 리뷰, 감사, rescue에 `--background`를 붙이면 작업 ID를 즉시 반환합니다. `/grok:status [job-id]`는 진행 상황을 표시하고(`--wait`는 작업이 끝날 때까지 대기), `/grok:result [job-id]`는 답변을 표시하며, `/grok:cancel [job-id]`는 작업을 중지합니다. 포그라운드 실행도 목록에 표시됩니다.
- `/grok:rescue --resume [job-id] <task>`는 같은 저장소의 이전 rescue 작업을 해당 Grok 세션에서 이어서 진행하고, `--fresh`는 새로 시작합니다. 편집 권한은 이전 실행에서 이어받지 않습니다.
- `/grok:transfer [--source <claude-jsonl>]`(Claude Code 전용)은 현재 Claude 대화를 새 Grok 세션에 전달하고, 이어서 진행할 수 있는 `grok --resume <session-id>` 명령을 표시합니다. 사용자와 Claude가 작성한 글은 xAI로 전송되며, 도구 입출력, 사고 과정, 하위 에이전트 메시지는 제외됩니다. `~/.claude/projects` 안의 기록만 사용할 수 있습니다. 공백이 포함된 경로는 작은따옴표로 감싸세요.
- `/grok:setup --enable-review-gate`(Claude Code 전용)를 실행하면 이 저장소에서 Claude가 응답을 마칠 때마다 Grok이 직전 작업을 리뷰합니다. Grok이 문제를 찾으면 Claude가 한 번 더 이어서 수정합니다. 기본값은 꺼짐이며, 리뷰할 때마다 Grok 사용량이 소모됩니다. `--disable-review-gate`로 끄십시오.
- 작업 기록은 저장소 밖의 플러그인 데이터 디렉터리에 저장소당 최대 50개까지 보관됩니다. 답변과 요청문의 처음 96자가 포함됩니다. Claude Code 세션이 끝나면 해당 세션의 실행 중인 작업을 중지하고 기록을 삭제합니다.

## MCP 서버

플러그인을 불러올 수 없는 MCP 클라이언트나 Toolport 같은 게이트웨이에서는 함께 제공되는 stdio 서버를 사용할 수 있습니다. `git clone https://github.com/1llum1n4t1s/KG.grok-plugin-cc`로 받은 뒤 `<plugin-root>`를 그 안의 `plugins/grok` 절대 경로로 바꾸고, 업데이트는 `git pull`로 하세요. 호스트의 플러그인 캐시는 버전마다 경로가 바뀌므로 지정하지 마세요.

```json
{
  "command": "bun",
  "args": ["--config=<plugin-root>/config/bunfig.toml", "--no-env-file", "<plugin-root>/scripts/grok-mcp.mjs"]
}
```

`review`, `adversarial_review`, `audit`, `x_search`, `rescue`, `imagine`, `video`, `setup`을 제공합니다. `cwd`는 절대 경로여야 합니다. `rescue`는 `write: true`일 때만 파일을 편집하고, `imagine`과 `video`는 `cwd` 안에 저장하며, 나머지는 읽기 전용입니다. Claude Code와 Codex에서는 플러그인만으로 충분합니다.

클라이언트의 요청 제한 시간을 600초 이상으로 설정하세요. 서버는 590초 후 실행을 중지합니다. `GROK_MCP_TIMEOUT_SECONDS`로 변경할 수 있으며 중지된 실행의 결과를 받을 수 있도록 클라이언트의 제한보다 10초 이상 짧게 지정하세요.

## 표시 언어

companion 메시지는 `GROK_PLUGIN_LANGUAGE`, `LC_ALL`, `LC_MESSAGES`, `LANG`, 시스템 언어, 영어 순으로 언어를 결정합니다(`ja`, `en`, `zh-CN`, `zh-TW`, `ko`, `es`, `fr`, `de`, `pt-BR`). `--language`는 별개의 설정으로, Grok 리뷰 텍스트의 언어를 지정합니다.

## 문제 해결

- HTTP 402와 `usage balance exhausted`: Grok Build의 사용량 잔액(구독 이미지 생성과 공유)이 소진되었습니다. 복구된 후 다시 시도하십시오.
- 이미지 도구에 SuperGrok 구독이 필요하다고 나오면 Imagine이 포함된 요금제를 사용하거나 `--allow-api-billing`과 함께 API 키를 사용하십시오.
- 타임아웃, 권한 거부, 불완전한 리뷰, 확인되지 않은 agent 중지는 실패한 호출입니다. 부분 출력을 완료된 결과로 취급하지 마십시오.
- 참조 이미지: `--image <path>`(반복 가능)로 편집하거나 참고할 PNG, JPEG 또는 WebP 파일을 전달합니다. 저장소 밖의 파일도 지정할 수 있으며 원본은 변경되지 않습니다. 이미지 한 장만 편집하면 그 이미지의 가로세로 비율이 유지됩니다.
- 이미지 모델: `--image-model <id>`(`GROK_PLUGIN_IMAGE_MODEL`), 편집에는 `--image-edit-model <id>`(`GROK_PLUGIN_IMAGE_EDIT_MODEL`)를 사용합니다. 기본값은 `grok-imagine-image-2.0`이며, 직접 `GROK_IMAGE_GEN_MODEL_OVERRIDE` / `GROK_IMAGE_EDIT_MODEL_OVERRIDE`를 설정한 경우는 예외입니다. `auto`를 전달하면 Grok이 선택합니다. `--effort`는 채팅 추론 깊이를 설정하며 이미지 품질과는 무관합니다.
- 읽기 전용 리뷰와 작업에서는 Python, Node.js, Bun, 셸 래퍼가 거부됩니다. 증거를 확인하려면 내장 파일 도구를 사용하십시오.

소스 빌드와 검증에 대해서는 [개발](CONTRIBUTING.md#english)을 참조하십시오. 런타임 구조는 [DESIGN.md](DESIGN.md)에 설명되어 있습니다.
