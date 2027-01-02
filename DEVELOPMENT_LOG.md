# 재생 연동 개발 기록

2027-01-02 · preview/playback-mode · Node.js 24.24.0 · Linux 모의 환경

기준판 2477a43에서 저장소 루트의 두 명령으로 매니저 75개와 도우미 85개가 통과했다. 아래 단계별 수치는 해당 시점의 각 확장 전체 테스트 수다. 실제 로그인·영상·진도 반영과 Windows/macOS 확인은 별도로 남아 있다. 각 기록은 해당 변경과 같은 커밋에 두고 다음 단계에서 직전 커밋을 참조한다.

```sh
node --test gg-course-clicker/tests/*.mjs
node --test gg-lesson-timer/tests/*.cjs
```

## 1단계 · 기준 2477a43dab

end-policy.js에서 기준시간+10초, 종료 적격, 휴넷 정리 예정 시각을 계산한다. background.js와 portal-end.js, cleanup-watch.js가 공유한다. 창 실행과 진도 대기 중에는 종료 판단을 하지 않는다. 도우미 86개 통과. 매니저 변경 없음. 다음 단계에서 설정 저장과 차시 시작 시점 고정을 추가한다.
