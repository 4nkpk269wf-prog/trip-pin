# 여행핀 (trip-pin)

여행지에서 GPS로 핀을 찍고, 붉은 선으로 이어 하루 이동 거리와 걸음수(추정)를 보는 웹앱.

- 지도: OpenFreeMap + MapLibre (API 키, 결제 없음)
- 주변 검색: OpenFreeMap 지도 조각 속 가게 정보 (검색어는 기기 밖으로 나가지 않음)
- 넓은 검색: OpenStreetMap Nominatim (검색을 누를 때만 요청). 주변에 없거나, 역이나 지역 이름이 붙은 말일 때 사용
- 핀, 메모, 사진은 사용하는 기기의 브라우저에만 저장되며 이 저장소에는 올라오지 않습니다.
- 빌드 과정 없음. GitHub Pages에서 `main` 브랜치의 `/ (root)`를 게시하면 됩니다.
- `python3 build.py`는 컴퓨터에서 더블클릭으로 여는 단일 HTML 파일을 상위 폴더에 만듭니다.
