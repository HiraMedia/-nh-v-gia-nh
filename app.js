import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import {
  getAuth, onAuthStateChanged, createUserWithEmailAndPassword,
  signInWithEmailAndPassword, signOut
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import {
  getFirestore, doc, setDoc, updateDoc, addDoc, getDocs, onSnapshot,
  collection, query, where, orderBy, limit, arrayUnion, arrayRemove, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

// ===== 1. CẤU HÌNH FIREBASE (THAY BẰNG KEY CỦA BẠN) =====
const firebaseConfig = {
  apiKey: "AIzaSyChopSJtcJgRngYp_GEr00qXXe4Qdzyff0",
  authDomain: "family-locator-4c9ef.firebaseapp.com",
  projectId: "family-locator-4c9ef",
  storageBucket: "family-locator-4c9ef.firebasestorage.app",
  messagingSenderId: "691089003856",
  appId: "1:691089003856:web:30b46a86d880608c228855",
  measurementId: "G-6TFHEQ43PZ"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

// ===== 2. BIẾN TRẠNG THÁI =====
let isRegisterMode = false;
let currentUserProfile = null;
let currentFamily = null;
let map = null;
let markers = {};
let zoneCircles = [];
let historyPolyline = null;
let selectedMember = null;
let gpsWatchId = null;
let lastZoneId = null;

const COLORS = ["#1E88E5", "#43A047", "#FB8C00", "#8E24AA", "#E53935", "#00ACC1"];

// ===== 3. XỬ LÝ ĐĂNG NHẬP / ĐĂNG KÝ =====
const authTitle = document.getElementById("auth-title");
const regFields = document.getElementById("register-fields");
const consentRow = document.getElementById("consent-row");
const authSubmitBtn = document.getElementById("auth-submit-btn");
const authToggleBtn = document.getElementById("auth-toggle-btn");

authToggleBtn.onclick = () => {
  isRegisterMode = !isRegisterMode;
  authTitle.textContent = isRegisterMode ? "Tạo tài khoản mới" : "Đăng nhập";
  authSubmitBtn.textContent = isRegisterMode ? "Đăng ký" : "Đăng nhập";
  authToggleBtn.textContent = isRegisterMode ? "Đã có tài khoản? Đăng nhập" : "Chưa có tài khoản? Đăng ký ngay";
  regFields.classList.toggle("hidden", !isRegisterMode);
  consentRow.classList.toggle("hidden", !isRegisterMode);
};

authSubmitBtn.onclick = async () => {
  const email = document.getElementById("auth-email").value.trim();
  const password = document.getElementById("auth-password").value;
  if (!email || !password) return alert("Vui lòng nhập email và mật khẩu.");

  try {
    if (isRegisterMode) {
      const name = document.getElementById("auth-name").value.trim();
      const phone = document.getElementById("auth-phone").value.trim();
      const consent = document.getElementById("auth-consent").checked;
      if (!name || !phone) return alert("Vui lòng nhập họ tên và số điện thoại.");
      if (!consent) return alert("Bạn cần đồng ý chia sẻ vị trí tự nguyện để đăng ký.");

      const cred = await createUserWithEmailAndPassword(auth, email, password);
      const color = COLORS[Math.floor(Math.random() * COLORS.length)];
      const avatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=${color.slice(1)}&color=fff&size=128`;

      await setDoc(doc(db, "users", cred.user.uid), {
        uid: cred.user.uid, email, name, phone, avatar, color,
        familyId: null, isSharing: true, shareBattery: true, shareHistory: true,
        location: null, batteryLevel: null, createdAt: Date.now()
      });
    } else {
      await signInWithEmailAndPassword(auth, email, password);
    }
  } catch (err) {
    alert("Lỗi: " + err.message);
  }
};

// ===== 4. CHUYỂN TAB =====
document.querySelectorAll(".nav-btn").forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-content").forEach((t) => t.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById(btn.dataset.tab).classList.add("active");
    if (btn.dataset.tab === "tab-map" && map) setTimeout(() => map.invalidateSize(), 200);
  };
});

// ===== 5. KHỞI TẠO BẢN ĐỒ & GPS =====
function initMap() {
  if (map) return;
  map = L.map("map", { zoomControl: false }).setView([10.7769, 106.7009], 13);
  L.tileLayer("https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}", {
    maxZoom: 20,
    attribution: "&copy; Google Maps"
  }).addTo(map);
}

function getDistanceMeters(lat1, lon1, lat2, lon2) {
  const R = 6371e3, toRad = (v) => (v * Math.PI) / 180;
  const a = Math.sin(toRad(lat2 - lat1) / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(toRad(lon2 - lon1) / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function startGPS() {
  if (!navigator.geolocation || gpsWatchId !== null) return;
  gpsWatchId = navigator.geolocation.watchPosition(
    async (pos) => {
      if (!currentUserProfile?.isSharing) return;
      const { latitude: lat, longitude: lng, speed } = pos.coords;

      let batteryLevel = null;
      if (currentUserProfile.shareBattery && navigator.getBattery) {
        try {
          const bat = await navigator.getBattery();
          batteryLevel = Math.round(bat.level * 100);
        } catch {}
      }

      // Kiểm tra vùng an toàn
      let currentZone = null;
      for (const z of (currentFamily?.safeZones || [])) {
        if (getDistanceMeters(lat, lng, z.lat, z.lng) <= (z.radius || 150)) {
          currentZone = z;
          break;
        }
      }

      if (currentFamily?.id) {
        if (currentZone && lastZoneId !== currentZone.id) {
          await addDoc(collection(db, "families", currentFamily.id, "alerts"), {
            type: "ARRIVE", message: `${currentUserProfile.name} đã đến ${currentZone.name}`,
            createdAt: serverTimestamp()
          });
        } else if (!currentZone && lastZoneId !== null) {
          const prev = (currentFamily.safeZones || []).find((z) => z.id === lastZoneId);
          await addDoc(collection(db, "families", currentFamily.id, "alerts"), {
            type: "LEAVE", message: `${currentUserProfile.name} đã rời khỏi ${prev ? prev.name : "vùng an toàn"}`,
            createdAt: serverTimestamp()
          });
        }
      }
      lastZoneId = currentZone ? currentZone.id : null;

      const statusText = currentZone ? `Đang ở ${currentZone.name}` : (speed > 1.5 ? "Đang di chuyển" : "Đang dừng lại");

      await updateDoc(doc(db, "users", currentUserProfile.uid), {
        location: { lat, lng, statusText, updatedAt: Date.now() },
        batteryLevel
      });

      if (currentUserProfile.shareHistory) {
        await addDoc(collection(db, "users", currentUserProfile.uid, "history"), {
          lat, lng, timestamp: Date.now()
        });
      }
    },
    (err) => console.warn("Lỗi GPS:", err.message),
    { enableHighAccuracy: true, maximumAge: 10000, timeout: 15000 }
  );
}

function stopGPS() {
  if (gpsWatchId !== null) {
    navigator.geolocation.clearWatch(gpsWatchId);
    gpsWatchId = null;
  }
}

// ===== 6. ĐỒNG BỘ REALTIME FIREBASE =====
let unsubProfile = null, unsubFamily = null, unsubMembers = null, unsubAlerts = null;

onAuthStateChanged(auth, (user) => {
  if (!user) {
    stopGPS();
    document.getElementById("auth-screen").classList.add("active");
    document.getElementById("app-screen").classList.remove("active");
    return;
  }

  document.getElementById("auth-screen").classList.remove("active");
  document.getElementById("app-screen").classList.add("active");
  initMap();

  if (unsubProfile) unsubProfile();
  unsubProfile = onSnapshot(doc(db, "users", user.uid), (snap) => {
    if (!snap.exists()) return;
    currentUserProfile = snap.data();
    renderProfileUI();

    if (currentUserProfile.isSharing) startGPS();
    else stopGPS();

    if (currentUserProfile.familyId) subscribeFamily(currentUserProfile.familyId);
    else {
      currentFamily = null;
      renderFamilyUI();
      renderMembers([currentUserProfile]);
    }
  });
});

function subscribeFamily(familyId) {
  if (unsubFamily) unsubFamily();
  unsubFamily = onSnapshot(doc(db, "families", familyId), (snap) => {
    if (!snap.exists()) return;
    currentFamily = { id: snap.id, ...snap.data() };
    renderFamilyUI();
    renderSafeZonesOnMap();
  });

  if (unsubMembers) unsubMembers();
  const qM = query(collection(db, "users"), where("familyId", "==", familyId));
  unsubMembers = onSnapshot(qM, (snap) => {
    const list = [];
    snap.forEach((d) => {
      const m = d.data();
      if (m.uid === currentUserProfile.uid || m.isSharing) list.push(m);
    });
    renderMembers(list);
  });

  if (unsubAlerts) unsubAlerts();
  const qA = query(collection(db, "families", familyId, "alerts"), orderBy("createdAt", "desc"), limit(30));
  unsubAlerts = onSnapshot(qA, (snap) => {
    const container = document.getElementById("alerts-list");
    container.innerHTML = snap.empty ? '<p class="sub-text center">Chưa có thông báo nào.</p>' : "";
    snap.forEach((d) => {
      const a = d.data();
      const time = a.createdAt?.toDate ? a.createdAt.toDate().toLocaleString("vi-VN") : "Vừa xong";
      const div = document.createElement("div");
      div.className = `alert-card ${a.type === "SOS" ? "sos" : ""}`;
      div.innerHTML = `
        <i class="fa-solid ${a.type === "SOS" ? "fa-triangle-exclamation" : "fa-bell"}"></i>
        <div><strong>${a.message}</strong><div class="sub-text">${time}</div></div>
      `;
      container.appendChild(div);
    });
  });
}

// ===== 7. HIỂN THỊ BẢN ĐỒ & THÀNH VIÊN =====
function renderMembers(members) {
  const listEl = document.getElementById("map-member-list");
  const manageEl = document.getElementById("family-member-manage");
  listEl.innerHTML = "";
  manageEl.innerHTML = "";

  members.forEach((m) => {
    // Marker trên bản đồ
    if (m.location) {
      const icon = L.divIcon({
        className: "",
        html: `<div class="custom-marker" style="border-color:${m.color}"><img src="${m.avatar}" /></div>`,
        iconSize: [44, 44], iconAnchor: [22, 22]
      });
      if (markers[m.uid]) {
        markers[m.uid].setLatLng([m.location.lat, m.location.lng]);
      } else {
        markers[m.uid] = L.marker([m.location.lat, m.location.lng], { icon })
          .addTo(map)
          .on("click", () => selectMember(m));
      }
    }

    // Dòng thành viên ở Bottom Sheet
    const timeStr = m.location?.updatedAt
      ? new Date(m.location.updatedAt).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })
      : "Chưa có GPS";

    const row = document.createElement("div");
    row.className = "member-row";
    row.onclick = () => selectMember(m);
    row.innerHTML = `
      <img src="${m.avatar}" style="border-color:${m.color}" />
      <div class="member-info">
        <div class="member-name">${m.name}</div>
        <div class="sub-text">${m.location?.statusText || "Chưa rõ"} • ${timeStr}</div>
      </div>
      ${m.shareBattery && m.batteryLevel !== null ? `<div class="battery-pill"><i class="fa-solid fa-battery-three-quarters"></i> ${m.batteryLevel}%</div>` : ""}
    `;
    listEl.appendChild(row);

    // Dòng quản lý ở tab Gia đình
    const mRow = document.createElement("div");
    mRow.className = "member-row";
    mRow.innerHTML = `
      <div class="member-info"><strong>${m.name}</strong><div class="sub-text">${m.phone}</div></div>
      ${currentFamily?.createdBy === currentUserProfile.uid && m.uid !== currentUserProfile.uid
        ? `<button class="icon-btn" style="color:#E53935;font-size:13px;font-weight:700" data-remove="${m.uid}">Xóa</button>` : ""}
    `;
    manageEl.appendChild(mRow);
  });

  manageEl.querySelectorAll("[data-remove]").forEach((btn) => {
    btn.onclick = async () => {
      const uid = btn.dataset.remove;
      await updateDoc(doc(db, "families", currentFamily.id), { members: arrayRemove(uid) });
      await updateDoc(doc(db, "users", uid), { familyId: null });
    };
  });
}

function selectMember(m) {
  selectedMember = m;
  if (historyPolyline) { map.removeLayer(historyPolyline); historyPolyline = null; }
  if (m.location) map.setView([m.location.lat, m.location.lng], 16);

  document.getElementById("detail-name").textContent = m.name;
  document.getElementById("detail-status").textContent = m.location?.statusText || "Chưa có vị trí";
  document.getElementById("member-detail-card").classList.remove("hidden");
}

document.getElementById("close-detail-btn").onclick = () => {
  document.getElementById("member-detail-card").classList.add("hidden");
  if (historyPolyline) { map.removeLayer(historyPolyline); historyPolyline = null; }
};

document.getElementById("btn-directions").onclick = () => {
  if (!selectedMember?.location) return;
  const { lat, lng } = selectedMember.location;
  window.open(`https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`, "_blank");
};

document.getElementById("btn-history").onclick = async () => {
  if (!selectedMember) return;
  if (!selectedMember.shareHistory) return alert(`${selectedMember.name} đã tắt chia sẻ lịch sử.`);
  const q = query(collection(db, "users", selectedMember.uid, "history"), orderBy("timestamp", "desc"), limit(30));
  const snap = await getDocs(q);
  const coords = snap.docs.map((d) => [d.data().lat, d.data().lng]).reverse();
  if (coords.length < 2) return alert("Chưa có đủ dữ liệu lịch sử di chuyển.");
  if (historyPolyline) map.removeLayer(historyPolyline);
  historyPolyline = L.polyline(coords, { color: "#1565C0", weight: 4 }).addTo(map);
  map.fitBounds(historyPolyline.getBounds());
};

function renderSafeZonesOnMap() {
  zoneCircles.forEach((c) => map.removeLayer(c));
  zoneCircles = [];
  (currentFamily?.safeZones || []).forEach((z) => {
    const c = L.circle([z.lat, z.lng], { radius: z.radius || 150, color: "#1E88E5", fillOpacity: 0.15 }).addTo(map);
    zoneCircles.push(c);
  });
}

// ===== 8. SOS, CHECK-IN, NHÓM GIA ĐÌNH & CÁ NHÂN =====
document.getElementById("btn-sos").onclick = async () => {
  if (!currentFamily?.id) return alert("Hãy tạo hoặc tham gia nhóm gia đình trước.");
  if (!confirm("Gửi cảnh báo SOS khẩn cấp tới cả gia đình?")) return;
  await addDoc(collection(db, "families", currentFamily.id, "alerts"), {
    type: "SOS", message: `KHẨN CẤP: ${currentUserProfile.name} vừa nhấn nút SOS!`,
    createdAt: serverTimestamp()
  });
  alert("Đã gửi cảnh báo SOS!");
};

document.getElementById("btn-checkin").onclick = async () => {
  if (!currentFamily?.id) return alert("Hãy tham gia nhóm gia đình trước.");
  await addDoc(collection(db, "families", currentFamily.id, "alerts"), {
    type: "CHECK_IN", message: `${currentUserProfile.name} đã Check-in an toàn.`,
    createdAt: serverTimestamp()
  });
  alert("Đã gửi thông báo Check-in!");
};

document.getElementById("btn-create-family").onclick = async () => {
  const name = document.getElementById("new-family-name").value.trim();
  if (!name) return alert("Nhập tên nhóm.");
  const inviteCode = Math.random().toString(36).substring(2, 8).toUpperCase();
  const ref = await addDoc(collection(db, "families"), {
    name, inviteCode, createdBy: currentUserProfile.uid,
    members: [currentUserProfile.uid], safeZones: [], createdAt: Date.now()
  });
  await updateDoc(doc(db, "users", currentUserProfile.uid), { familyId: ref.id });
};

document.getElementById("btn-join-family").onclick = async () => {
  const code = document.getElementById("join-code-input").value.trim().toUpperCase();
  const snap = await getDocs(query(collection(db, "families"), where("inviteCode", "==", code)));
  if (snap.empty) return alert("Mã mời không hợp lệ.");
  const fam = snap.docs[0];
  await updateDoc(doc(db, "families", fam.id), { members: arrayUnion(currentUserProfile.uid) });
  await updateDoc(doc(db, "users", currentUserProfile.uid), { familyId: fam.id });
};

document.getElementById("btn-copy-code").onclick = () => {
  navigator.clipboard.writeText(currentFamily.inviteCode);
  alert("Đã sao chép mã mời: " + currentFamily.inviteCode);
};

document.getElementById("btn-add-zone").onclick = async () => {
  const name = document.getElementById("safe-zone-name").value.trim();
  if (!name || !currentUserProfile?.location) return alert("Nhập tên địa điểm và bật GPS.");
  await updateDoc(doc(db, "families", currentFamily.id), {
    safeZones: arrayUnion({
      id: Date.now().toString(), name,
      lat: currentUserProfile.location.lat, lng: currentUserProfile.location.lng, radius: 150
    })
  });
  document.getElementById("safe-zone-name").value = "";
};

function renderFamilyUI() {
  document.getElementById("no-family-view").classList.toggle("hidden", !!currentFamily);
  document.getElementById("has-family-view").classList.toggle("hidden", !currentFamily);
  document.getElementById("map-family-name").textContent = currentFamily ? currentFamily.name : "Thành viên gia đình";
  if (!currentFamily) return;
  document.getElementById("family-invite-code").textContent = currentFamily.inviteCode;
  const ul = document.getElementById("safe-zone-list");
  ul.innerHTML = (currentFamily.safeZones || []).map((z) => `<li>• ${z.name} (bán kính ${z.radius}m)</li>`).join("");
}

function renderProfileUI() {
  const p = currentUserProfile;
  document.getElementById("profile-avatar").src = p.avatar;
  document.getElementById("profile-name").textContent = p.name;
  document.getElementById("profile-info").textContent = `${p.phone} • ${p.email}`;
  document.getElementById("toggle-sharing").checked = p.isSharing;
  document.getElementById("toggle-battery").checked = p.shareBattery;
  document.getElementById("toggle-history").checked = p.shareHistory;

  const banner = document.getElementById("privacy-banner");
  banner.classList.toggle("off", !p.isSharing);
  document.getElementById("privacy-banner-text").textContent = p.isSharing
    ? "Đang chia sẻ vị trí thời gian thực"
    : "Bạn đang TẮT chia sẻ vị trí";
}

["toggle-sharing", "toggle-battery", "toggle-history"].forEach((id) => {
  document.getElementById(id).onchange = async (e) => {
    const field = id === "toggle-sharing" ? "isSharing" : id === "toggle-battery" ? "shareBattery" : "shareHistory";
    await updateDoc(doc(db, "users", currentUserProfile.uid), { [field]: e.target.checked });
  };
});

document.getElementById("btn-logout").onclick = () => signOut(auth);