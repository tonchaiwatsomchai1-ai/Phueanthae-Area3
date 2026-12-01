1. ใน Firebase Console → Firestore Database → Rules ให้วางบล็อกจาก firestore-audit-rules-block.txt ภายใน match /databases/{database}/documents { ... } ก่อนปีกกาปิดของบล็อกนี้ เก็บกฎเดิมทั้งหมดไว้ แล้วกด Publish
2. อัปโหลด public/index.html และ public/firebase-audit.js ไปที่ public บน GitHub แล้วรอ Vercel Ready
3. ให้พนักงานเข้าสู่ระบบจากมือถือ แล้วเปิด Audit Log ด้วยบัญชีแอดมินบนคอมเพื่อดูรายการใหม่
ประวัติเดิมยังอยู่ในเบราว์เซอร์ต้นทาง ระบบกลางเก็บกิจกรรมใหม่พร้อม UID ชื่อผู้ใช้ และเวลาที่ Firestore รับข้อมูล
