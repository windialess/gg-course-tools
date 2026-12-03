# GG Course Tools

경기도인재개발원 학습목록과 휴넷 과정 홈을 위한 Windows·macOS용 Chrome 확장 프로그램입니다. Chrome 120 이상에서 사용할 수 있습니다.

| 도구 | 버전 | 기능 |
| --- | --- | --- |
| [GG 학습 클리커](gg-course-clicker/README.md) | 0.19.1 | 자동 감시를 시작하면 마이캠퍼스 학습목록을 즉시 확인하고, 이후 선택한 주기로 반복합니다. |
| [차시 이동 타이머](gg-lesson-timer/README.md) | 0.2.10 | 휴넷 과정 홈에서 시작 버튼을 누르면 타이머가 켜지고, 기준 학습시간이 지나면 다음 차시를 엽니다. |

## 설치

1. [ZIP 다운로드](https://github.com/windialess/gg-course-tools/archive/refs/heads/main.zip)를 누르고 압축을 풉니다.
2. Chrome 주소창에 `chrome://extensions`를 입력하고 **개발자 모드**를 켭니다.
3. **압축해제된 확장 프로그램을 로드합니다**를 눌러 `manifest.json`이 들어 있는 `gg-course-clicker` 또는 `gg-lesson-timer` 폴더를 선택합니다. 두 도구를 쓰려면 폴더를 하나씩 불러옵니다.

## 시작하기

- **학습 클리커**를 쓰려면 경기도인재개발원에 로그인하고 마이캠퍼스의 학습목록을 엽니다. 클리커 팝업에서 **지금 검사 (클릭 없음)** 버튼을 눌러 목록이 인식되는지 확인합니다. 실제 자동 감시를 시작하려면 테스트 모드를 해제하고 주기를 선택합니다.
- **차시 이동 타이머**를 쓰려면 휴넷 과정 홈을 엽니다. 화면의 **차시 이동 타이머** 패널에서 시작 차시를 선택하고 **선택 차시부터 시작**을 누릅니다.

기관의 학습 운영 기준에 따라 사용하고, 진도와 수료 여부는 교육 사이트에서 확인하세요. 이 프로젝트는 기관의 공식 서비스와 별도로 개발되었습니다.

## 업데이트

1. 사용 중인 확장 프로그램의 감시나 타이머를 중지합니다.
2. 새 ZIP을 풀고 해당 도구의 파일을 기존 설치 폴더에 복사합니다.
3. `chrome://extensions`에서 해당 확장 프로그램의 **새로고침**을 누른 뒤 학습목록이나 과정 홈을 다시 엽니다.

## 자동 테스트

- 학습 클리커는 `gg-course-clicker` 폴더에서 `npm test`를 실행합니다.
- 차시 이동 타이머는 `gg-lesson-timer` 폴더에서 `node --test "tests/*.cjs"`를 실행합니다.

[Chrome 확장 프로그램 설치 및 새로고침 공식 안내](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world)
