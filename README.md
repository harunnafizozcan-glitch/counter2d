# Online Counter Arena

Tarayıcıda çalışan, **online (WebSocket)**, çok oyunculu mini “counter” oyunu.

## Kurulum

1) Node.js 18+ kurulu olsun.  
2) Bu klasörde:

```bash
npm install
npm start
```

Sonra tarayıcıdan aç:
- `http://localhost:3000`

## Oynanış

- **WASD / Ok tuşları** ile hareket et.
- Coin üstüne basınca **skor +1**.
- En az **2 oyuncu** gelince maç otomatik başlar.
- **Yeni maç** butonu yeni seed ile **farklı harita** üretir.

## Online test

- Aynı bilgisayarda: 2 sekme aç.
- Aynı ağda (LAN): diğer cihazdan `http://BILGISAYAR-IP:3000` ile bağlan.

