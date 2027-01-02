# 재생 연동 개발 기록

2027-01-02 · preview/playback-mode · Node.js 24.24.0 · Linux 모의 환경

기준판 2477a43에서 저장소 루트의 두 명령으로 매니저 75개와 도우미 85개가 통과했다. 아래 단계별 수치는 해당 시점의 각 확장 전체 테스트 수다. 실제 로그인·영상·진도 반영과 Windows/macOS 확인은 별도로 남아 있다. 각 기록은 해당 변경과 같은 커밋에 두고 다음 단계에서 직전 커밋을 참조한다.

```sh
node --test gg-course-clicker/tests/*.mjs
node --test gg-lesson-timer/tests/*.cjs
```

## 1단계 · 기준 2477a43dab

end-policy.js에서 기준시간+10초, 종료 적격, 휴넷 정리 예정 시각을 계산한다. background.js와 portal-end.js, cleanup-watch.js가 공유한다. 창 실행과 진도 대기 중에는 종료 판단을 하지 않는다. 도우미 86개 통과. 매니저 변경 없음. 다음 단계에서 설정 저장과 차시 시작 시점 고정을 추가한다.

## 2단계 · 기준 34712d4887

mode-settings.js는 lessonMode를 chrome.storage.local에 저장하고 미설정·오류 값은 playback으로 읽는다. 차시 요청 시 고정하며 실행 중 다시 읽지 않는다. 시간 연동 회귀 테스트는 timer를 명시한다. 정책 입력이 끝난 미디어와 마지막 콘텐츠를 구별한다. 실제 종료 경로 연결 전까지 기존 시간 정책을 사용한다. 도우미 89개 통과. 다음 작업은 관측기 연결이다.
