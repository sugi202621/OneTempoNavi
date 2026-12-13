
const MAPBOX_TOKEN = "pk.eyJ1Ijoic2dtdCIsImEiOiJjbXc3cHdydHcwMnhtMnlwbHdqZjhkdDdkIn0.z96KD91KMD6vQ_L2AXxHTg";

mapboxgl.accessToken = MAPBOX_TOKEN;

// ==============================
// 地図の作成
// ==============================

const map = new mapboxgl.Map({
  container: "map",
  style: "mapbox://styles/mapbox/streets-v12",
  center: [130.7079, 32.8031],
  zoom: 13
});

// ==============================
// HTML要素
// ==============================

const destinationInput = document.getElementById("destination");
const suggestionsElement = document.getElementById("suggestions");
const searchButton = document.getElementById("search-button");
const locationButton = document.getElementById("location-button");
const recenterButton = document.getElementById("recenter-button");
const voiceButton = document.getElementById("voice-button");
const statusText = document.getElementById("status");

// ==============================
// 状態の保存
// ==============================

let currentMarker = null;
let destinationMarker = null;
// 目的地検索候補の状態
let selectedSuggestion = null;
let suggestionTimer = null;
let suggestionRequestId = 0;
let searchSessionToken = crypto.randomUUID();

let locationWatchId = null;
let currentLocation = null;

let routeManeuvers = [];
let routeCoordinates = [];

let hasInitialLocationFocus = false;

// ==============================
// 日本語表示
// ==============================

map.on("load", () => {

  const layers = map.getStyle().layers;

  layers.forEach((layer) => {

    if (
      layer.type === "symbol" &&
      layer.layout &&
      layer.layout["text-field"]
    ) {

      map.setLayoutProperty(
        layer.id,
        "text-field",
        [
          "coalesce",
          ["get", "name_ja"],
          ["get", "name"]
        ]
      );

    }

  });

});

// 画面サイズ変更時に地図を調整
window.addEventListener("resize", () => {
  map.resize();
});

// ==============================
// 音声案内
// ==============================

function speakAnnouncement(maneuver) {

  let message = "";

  const instruction = maneuver.instruction || "";
  const modifier = maneuver.modifier || "";

  // 目的地
  if (maneuver.type === "arrive") {

    message = "目的地でした。";

  }

  // 高速道路などの出口
  else if (
    maneuver.type === "off ramp" ||
    instruction.includes("出口")
  ) {

    message = "さっきの出口でした。";

  }

  // 右折
  else if (modifier.includes("right")) {

    message = "右でした。";

  }

  // 左折
  else if (modifier.includes("left")) {

    message = "左でした。";

  }

  // 案内対象外
  if (message === "") {

    console.log(
      "音声案内対象外:",
      instruction
    );

    return;

  }

  // 音声機能の確認
  if (!("speechSynthesis" in window)) {

    console.error(
      "このブラウザは音声案内に対応していません。"
    );

    statusText.textContent =
      "このブラウザは音声案内に対応していません。";

    return;

  }

  // 音声の重複を防ぐ
  window.speechSynthesis.cancel();

  const utterance =
    new SpeechSynthesisUtterance(message);

  utterance.lang = "ja-JP";
  utterance.rate = 1.0;
  utterance.pitch = 1.0;
  utterance.volume = 1.0;

  utterance.onerror = (event) => {

    console.error("音声再生エラー:", event.error);

    statusText.textContent =
      "音声を再生できませんでした。";

  };

  window.speechSynthesis.speak(utterance);

  console.log("音声案内:", message);

  statusText.textContent =
    "音声案内：" + message;

}

// ==============================
// 音声テストボタン
// ==============================

voiceButton.addEventListener("click", () => {

  if (!("speechSynthesis" in window)) {

    statusText.textContent =
      "このブラウザは音声案内に対応していません。";

    return;

  }

  window.speechSynthesis.cancel();

  const utterance =
    new SpeechSynthesisUtterance(
      "音声案内のテストです。"
    );

  utterance.lang = "ja-JP";
  utterance.rate = 1.0;
  utterance.pitch = 1.0;
  utterance.volume = 1.0;

  window.speechSynthesis.speak(utterance);

  statusText.textContent =
    "音声テストを再生しています。";

});

// ==============================
// 距離計算
// ==============================

function calculateDistance(point1, point2) {

  const R = 6371000;

  const lat1 = point1[1] * Math.PI / 180;
  const lat2 = point2[1] * Math.PI / 180;

  const dLat =
    (point2[1] - point1[1]) * Math.PI / 180;

  const dLon =
    (point2[0] - point1[0]) * Math.PI / 180;

  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) *
    Math.cos(lat2) *
    Math.sin(dLon / 2) ** 2;

  return R * 2 * Math.atan2(
    Math.sqrt(a),
    Math.sqrt(1 - a)
  );

}

// ==============================
// 案内地点の進行方向
// ==============================

function getManeuverDirection(maneuver) {

  if (routeCoordinates.length < 2) {
    return null;
  }

  let nearestIndex = 0;
  let nearestDistance = Infinity;

  routeCoordinates.forEach((coordinate, index) => {

    const distance = calculateDistance(
      maneuver.location,
      coordinate
    );

    if (distance < nearestDistance) {

      nearestDistance = distance;
      nearestIndex = index;

    }

  });

  const beforeIndex = Math.max(
    0,
    nearestIndex - 1
  );

  const afterIndex = Math.min(
    routeCoordinates.length - 1,
    nearestIndex + 1
  );

  const before = routeCoordinates[beforeIndex];
  const after = routeCoordinates[afterIndex];

  const latitude =
    maneuver.location[1] * Math.PI / 180;

  const dx =
    (after[0] - before[0]) *
    Math.cos(latitude) *
    111320;

  const dy =
    (after[1] - before[1]) *
    111320;

  const length = Math.sqrt(
    dx * dx + dy * dy
  );

  if (length === 0) {
    return null;
  }

  return {
    x: dx / length,
    y: dy / length
  };

}

// ==============================
// 案内地点からの進行方向距離
// ==============================

function getSignedDistance(position, maneuver) {

  const direction = maneuver.direction;

  if (!direction) {
    return null;
  }

  const latitude =
    maneuver.location[1] * Math.PI / 180;

  const dx =
    (position[0] - maneuver.location[0]) *
    Math.cos(latitude) *
    111320;

  const dy =
    (position[1] - maneuver.location[1]) *
    111320;

  return (
    dx * direction.x +
    dy * direction.y
  );

}

// ==============================
// 案内地点の通過判定
// ==============================

function checkManeuverPassage(position, accuracy) {

  // GPS精度が悪い場合は判定しない
  if (accuracy > 25) {
    return;
  }

  routeManeuvers.forEach((maneuver) => {

    if (maneuver.announced) {
      return;
    }

    const signedDistance =
      getSignedDistance(position, maneuver);

    if (signedDistance === null) {
      return;
    }

    // まだ通過していない場合
    if (!maneuver.passed) {

      const previous =
        maneuver.previousSignedDistance;

      // 手前から通過後へ移動したか確認
      if (
        previous !== null &&
        previous < -5 &&
        signedDistance > 5
      ) {

        maneuver.passed = true;

        console.log(
          "案内地点を通過しました:",
          maneuver.instruction
        );

      }

    } else {

      // 通過後さらに10m進んだか確認
      if (signedDistance >= 10) {

        maneuver.announced = true;

        console.log(
          "遅延案内の実行地点に到達:",
          maneuver.instruction
        );

        // 音声案内
        speakAnnouncement(maneuver);

      }

    }

    maneuver.previousSignedDistance =
      signedDistance;

  });

}


// ==============================
// 現在地取得・追跡
// ==============================

// GPS追跡を開始する関数
function startLocationTracking() {

	// すでに追跡中なら何もしない
	if (locationWatchId !== null) {
	  return;
	}
    
	// 位置情報に対応しているか確認
	if (!navigator.geolocation) {
    
	  statusText.textContent =
	    "このブラウザでは位置情報を利用できません。";
    
	  return;
	}
    
	statusText.textContent =
	  "現在地を取得しています...";
    
	locationButton.innerHTML =
	  "<span>📍</span> 追跡を停止";
    
	// GPS追跡開始
	locationWatchId =
	  navigator.geolocation.watchPosition(
    
	    (position) => {
    
		const longitude =
		  position.coords.longitude;
    
		const latitude =
		  position.coords.latitude;
    
		currentLocation = [
		  longitude,
		  latitude
		];
    
		// 現在地マーカーの作成・更新
		if (currentMarker === null) {
    
		  currentMarker = new mapboxgl.Marker({
		    color: "#00aa66"
		  })
		    .setLngLat(currentLocation)
		    .addTo(map);
    
		} else {
    
		  currentMarker.setLngLat(
		    currentLocation
		  );
    
		}
    
		// 最初の位置取得時だけ地図を移動
		if (!hasInitialLocationFocus) {
    
		  map.easeTo({
		    center: currentLocation,
		    zoom: 16,
		    duration: 800
		  });
    
		  hasInitialLocationFocus = true;
    
		  statusText.textContent =
		    "現在地を取得しました。";
    
		}
    
		// ルートがある場合は通過判定
		if (routeManeuvers.length > 0) {
    
		  checkManeuverPassage(
		    currentLocation,
		    position.coords.accuracy
		  );
    
		} else {
    
		  statusText.textContent =
		    "現在地を追跡中です。";
    
		}
    
	    },
    
	    (error) => {
    
		console.error(
		  "位置情報エラー:",
		  error
		);
    
		if (error.code === 1) {
    
		  statusText.textContent =
		    "位置情報が許可されていません。ブラウザの設定を確認してください。";
    
		} else if (error.code === 2) {
    
		  statusText.textContent =
		    "現在地を取得できません。GPSの状態を確認してください。";
    
		} else if (error.code === 3) {
    
		  statusText.textContent =
		    "位置情報の取得がタイムアウトしました。";
    
		} else {
    
		  statusText.textContent =
		    "現在地を取得できませんでした。";
    
		}
    
		// エラー時は追跡を停止
		if (locationWatchId !== null) {
    
		  navigator.geolocation.clearWatch(
		    locationWatchId
		  );
    
		  locationWatchId = null;
    
		}
    
		locationButton.innerHTML =
		  "<span>📍</span> 現在地を追跡";
    
	    },
    
	    {
		enableHighAccuracy: true,
		maximumAge: 1000,
		timeout: 10000
	    }
    
	  );
    
    }
    
    
    // GPS追跡を停止する関数
    function stopLocationTracking() {
    
	if (locationWatchId === null) {
	  return;
	}
    
	navigator.geolocation.clearWatch(
	  locationWatchId
	);
    
	locationWatchId = null;
    
	locationButton.innerHTML =
	  "<span>📍</span> 現在地を追跡";
    
	statusText.textContent =
	  "現在地の追跡を停止しました。";
    
    }
    
    
    // 現在地ボタン
    locationButton.addEventListener("click", () => {
    
	if (locationWatchId !== null) {
    
	  stopLocationTracking();
    
	} else {
    
	  startLocationTracking();
    
	}
    
    });
    
    
    // サイトを開いたときに自動でGPS追跡を開始
    window.addEventListener("load", () => {
    
	startLocationTracking();
    
    });
    

// ==============================
// 現在地へ戻る
// ==============================

recenterButton.addEventListener("click", () => {

  if (currentLocation === null) {

    statusText.textContent =
      "先に現在地を取得してください。";

    return;

  }

  map.easeTo({
    center: currentLocation,
    zoom: 16,
    duration: 700
  });

});

// ==============================
// 目的地検索候補
// ==============================

// 候補一覧を非表示にする
function hideSuggestions() {
	suggestionsElement.replaceChildren();
	suggestionsElement.classList.remove("is-visible");
    }
    
    // 入力内容から検索候補を取得する
    async function fetchSuggestions(query, requestId) {
    
	if (query.length < 2) {
	  hideSuggestions();
	  return;
	}
    
	const params = new URLSearchParams({
	  q: query,
	  language: "ja",
	  country: "JP",
	  limit: "5",
	  session_token: searchSessionToken,
	  access_token: MAPBOX_TOKEN
	});
    
	if (currentLocation !== null) {
	  params.set("proximity", currentLocation.join(","));
	}
    
	const url =
	  "https://api.mapbox.com/search/searchbox/v1/suggest?" +
	  params.toString();
    
	try {
    
	  const response = await fetch(url);
    
	  if (!response.ok) {
	    throw new Error("検索候補を取得できませんでした。");
	  }
    
	  const data = await response.json();
    
	  // 古い検索結果なら表示しない
	  if (requestId !== suggestionRequestId) {
	    return;
	  }
    
	  suggestionsElement.replaceChildren();
    
	  if (!data.suggestions || data.suggestions.length === 0) {
    
	    const message = document.createElement("div");
	    message.className = "suggestion-item";
	    message.textContent = "候補が見つかりませんでした。";
    
	    suggestionsElement.appendChild(message);
	    suggestionsElement.classList.add("is-visible");
    
	    return;
	  }
	  data.suggestions.forEach((suggestion) => {

		const button = document.createElement("button");
	    
		button.type = "button";
		button.className = "suggestion-item";
	    
		// 施設名・地名
		const name = document.createElement("span");
		name.className = "suggestion-name";
		name.textContent = suggestion.name;
	    
		button.appendChild(name);
	    
		// 住所
		if (
		  suggestion.full_address &&
		  suggestion.full_address !== suggestion.name
		) {
	    
		  const address = document.createElement("span");
		  address.className = "suggestion-address";
		  address.textContent = suggestion.full_address;
	    
		  button.appendChild(address);
	    
		}
	    
		// 候補を選択したとき
		button.addEventListener("click", () => {
	    
		  destinationInput.value = suggestion.name;
	    
		  selectedSuggestion = suggestion;
	    
		  hideSuggestions();
	    
		  statusText.textContent =
		    "目的地を選択しました。検索ボタンを押してください。";
	    
		});
	    // 現在地からの概算距離を表示
if (
	currentLocation !== null &&
	typeof suggestion.distance === "number"
    ) {
    
	const distance = document.createElement("span");
    
	distance.className = "suggestion-distance";
    
	if (suggestion.distance >= 1000) {
	  distance.textContent =
	    "現在地から約" +
	    (suggestion.distance / 1000).toFixed(1) +
	    " km";
	} else {
	  distance.textContent =
	    "現在地から約" +
	    Math.round(suggestion.distance) +
	    " m";
	}
    
	button.appendChild(distance);
    
    }
		suggestionsElement.appendChild(button);
	    
	    });
    
	  suggestionsElement.classList.add("is-visible");
    
	} catch (error) {
    
	  console.error("検索候補エラー:", error);
    
	}
    
    }
    
    
    // 入力するたびに候補を検索する
    destinationInput.addEventListener("input", () => {
    
	selectedSuggestion = null;
    
	clearTimeout(suggestionTimer);
    
	const query = destinationInput.value.trim();
    
	const requestId = ++suggestionRequestId;
    
	if (query.length < 2) {
	  hideSuggestions();
	  return;
	}
    
	suggestionTimer = setTimeout(() => {
    
	  fetchSuggestions(query, requestId);
    
	}, 300);
    
    });
    
// ==============================
// 目的地検索・ルート表示
// ==============================

searchButton.addEventListener("click", async () => {

  const destinationName =
    destinationInput.value.trim();

  if (destinationName === "") {

    statusText.textContent =
      "目的地を入力してください。";

    return;

  }

  if (currentLocation === null) {

    statusText.textContent =
      "先に現在地を取得してください。";

    return;

  }

  searchButton.disabled = true;

  statusText.textContent =
    "目的地を検索しています...";

  try {

// ==============================
// 目的地検索
// ==============================

let destination;

// 候補から選択されている場合
if (selectedSuggestion !== null) {

  const retrieveUrl =
    "https://api.mapbox.com/search/searchbox/v1/retrieve/" +
    encodeURIComponent(selectedSuggestion.mapbox_id) +
    "?session_token=" + searchSessionToken +
    "&access_token=" + MAPBOX_TOKEN;

  const retrieveResponse =
    await fetch(retrieveUrl);

  if (!retrieveResponse.ok) {
    throw new Error("選択した目的地を取得できませんでした。");
  }

  const retrieveData =
    await retrieveResponse.json();

  if (
    !retrieveData.features ||
    retrieveData.features.length === 0
  ) {
    throw new Error("選択した目的地が見つかりませんでした。");
  }

  destination = retrieveData.features[0];

  // 次の検索用にセッションを更新
  searchSessionToken = crypto.randomUUID();

  selectedSuggestion = null;

}

// 候補を選択せずに検索した場合
else {

  const searchUrl =
    "https://api.mapbox.com/search/searchbox/v1/forward" +
    "?q=" + encodeURIComponent(destinationName) +
    "&language=ja" +
    "&country=JP" +
    "&limit=1" +
    "&proximity=" + currentLocation.join(",") +
    "&access_token=" + MAPBOX_TOKEN;

  const searchResponse =
    await fetch(searchUrl);

  if (!searchResponse.ok) {
    throw new Error("目的地検索に失敗しました。");
  }

  const searchData =
    await searchResponse.json();

  if (
    !searchData.features ||
    searchData.features.length === 0
  ) {
    throw new Error("目的地が見つかりませんでした。");
  }

  destination = searchData.features[0];

}

hideSuggestions();

const destinationCoordinates =
  destination.geometry.coordinates;

const destinationLabel =
  destination.properties.name ||
  destinationName;

    // ==============================
    // 目的地マーカー
    // ==============================

    if (destinationMarker !== null) {

      destinationMarker.remove();

    }

    destinationMarker = new mapboxgl.Marker({
      color: "#e53935"
    })
      .setLngLat(destinationCoordinates)
      .setPopup(
        new mapboxgl.Popup().setText(
          destinationLabel
        )
      )
      .addTo(map);

    // ==============================
    // ルート検索
    // ==============================

    statusText.textContent =
      "ルートを検索しています...";

    const routeUrl =
      "https://api.mapbox.com/directions/v5/mapbox/driving/" +
      currentLocation.join(",") +
      ";" +
      destinationCoordinates.join(",") +
      "?geometries=geojson" +
      "&overview=full" +
      "&steps=true" +
      "&language=ja" +
      "&access_token=" + MAPBOX_TOKEN;

    const routeResponse =
      await fetch(routeUrl);

    if (!routeResponse.ok) {

      throw new Error(
        "ルート検索に失敗しました。"
      );

    }

    const routeData =
      await routeResponse.json();

    if (
      !routeData.routes ||
      routeData.routes.length === 0
    ) {

      throw new Error(
        "ルートが見つかりませんでした。"
      );

    }

    const route = routeData.routes[0];

    // ==============================
    // ルート座標を保存
    // ==============================

    routeCoordinates =
      route.geometry.coordinates;

    routeManeuvers = [];

    // ==============================
    // 案内地点を取得
    // ==============================

    
routeManeuvers = route.legs.flatMap(
	(leg) => {
    
	  // 音声案内が必要な地点だけを抽出
	  const importantSteps = leg.steps.filter((step) => {
    
	    const type = step.maneuver.type;
    
	    return [
		"turn",
		"off ramp",
		"arrive",
		"end of road",
		"fork",
		"roundabout",
		"rotary",
		"roundabout turn",
		"exit roundabout"
	    ].includes(type);
    
	  });
    
	  return importantSteps.map((step) => {
    
	    const maneuver = {
    
		location: step.maneuver.location,
    
		type: step.maneuver.type,
    
		modifier:
		  step.maneuver.modifier || "",
    
		instruction:
		  step.maneuver.instruction,
    
		roadName: step.name,
    
		direction: null,
    
		previousSignedDistance: null,
    
		passed: false,
    
		announced: false
    
	    };
    
	    maneuver.direction =
		getManeuverDirection(maneuver);
    
	    return maneuver;
    
	  });
    
	}
    );
    
    console.log("ルート上の案内地点:");

    console.table(
      routeManeuvers.map((item) => ({

        経度: item.location[0],

        緯度: item.location[1],

        動作: item.type,

        方向: item.modifier,

        案内: item.instruction,

        道路名: item.roadName

      }))
    );

    // ==============================
    // 古いルートを削除
    // ==============================

    if (map.getLayer("route-line")) {

      map.removeLayer("route-line");

    }

    if (map.getSource("route")) {

      map.removeSource("route");

    }

    // ==============================
    // 新しいルートを登録
    // ==============================

    const routeGeoJSON = {

      type: "Feature",

      properties: {},

      geometry: route.geometry

    };

    map.addSource("route", {

      type: "geojson",

      data: routeGeoJSON

    });

    map.addLayer({

      id: "route-line",

      type: "line",

      source: "route",

      layout: {

        "line-join": "round",

        "line-cap": "round"

      },

      paint: {

        "line-color": "#2878ff",

        "line-width": 6

      }

    });

    // ==============================
    // ルート全体を表示
    // ==============================

    const coordinates =
      route.geometry.coordinates;

    const bounds = coordinates.reduce(

      (bounds, coordinate) => {

        return bounds.extend(coordinate);

      },

      new mapboxgl.LngLatBounds(
        coordinates[0],
        coordinates[0]
      )

    );

    map.fitBounds(bounds, {

      padding: 50,

      duration: 1000

    });

    // ==============================
    // 検索結果を表示
    // ==============================

    const distanceKm =
      (route.distance / 1000).toFixed(2);

    const durationMin =
      Math.ceil(route.duration / 60);

    statusText.textContent =
      "目的地：" + destinationLabel +
      " / 距離：" + distanceKm + " km" +
      " / 所要時間：" + durationMin + " 分";

  } catch (error) {

    console.error(error);

    statusText.textContent =
      error.message;

  } finally {

    searchButton.disabled = false;

  }

});
