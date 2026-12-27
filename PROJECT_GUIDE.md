# 🚀 Kirya Delivery Platform - Complete Project Guide

A modern, role-based delivery platform built with **HTML5, CSS3, and vanilla JavaScript**. Includes separate applications for customers, riders, merchants, and platform administrators.

---

## 📋 Project Overview

Kirya is a Firebase-backed multi-role delivery application:

| Role | App | Purpose | Status |
|------|-----|---------|--------|
| 🛒 **User** | Customer App | Browse the live catalog and place cash-on-delivery orders | Production flow |
| 🏍️ **Rider** | Driver App | Share device location and process server-assigned deliveries | Production flow |
| 🏪 **Merchant** | Seller Dashboard | Control ordering availability and process the live order inbox | Production flow |
| 🛡️ **Admin** | Platform Control | Onboard businesses, provision staff, activate ordering, and dispatch orders | Production flow |

Role-specific entry pages wrap the shared application in `index.html`. Catalogs, orders, merchant availability, staff access, and rider operations use Firebase Authentication and Cloud Functions backed by Firestore. Customer browsing is limited to active merchants explicitly marked `sampleData: false`; legacy records without that marker and businesses marked as sample data are excluded. Customer checkout prices are quoted and revalidated by the server. Rider location sharing requires device permission and HTTPS (or localhost).

Delivery geography is stored in Firestore and administered through separate region, district, town, city, and landmark sections. The one-time default-location migration seeds the previous directory into cloud storage; customer address selection reads only active cloud records.

Customer browse categories and their image/type mappings are also cloud-managed. The one-time category migration seeds the existing browse categories; customer home/search screens consume only active category records.

---

## 🎯 Quick Start

### 1. Start the Server
```bash
cd /workspaces/Kiryaapp
python3 -m http.server 8000
```

### 2. Open in Browser
- **Landing Page (Entry Point):** http://localhost:8000/landing.html
- **Shared App:** http://localhost:8000/index.html
- **User App:** http://localhost:8000/apps/user/index.html
- **Rider App:** http://localhost:8000/apps/rider/index.html
- **Merchant App:** http://localhost:8000/apps/merchant/index.html
- **Admin App:** http://localhost:8000/apps/admin/index.html

### Production data setup

Configure Firebase Authentication and deploy the Functions before testing operational workflows. An administrator creates a business from the admin onboarding form, provisions and links its merchant account, confirms its live catalog and fees, then activates ordering. No sample businesses or promotional menus are seeded by the app. Prototype records stored in this browser are cleared once after the production-data update; Firestore records are not deleted automatically.

---

## 📁 Project Structure

```
Kiryaapp/
│
├── 🎯 ENTRY POINTS
│   ├── landing.html              # Map-selection onboarding
│   └── index.html                # Shared customer and operations app
│
├── 🎨 DESIGN SYSTEM
│   ├── style.css                 # Main app styles
│   └── packages/shared/
│       ├── app-theme.css         # Role-specific theme
│       └── constants.js          # Shared config
│
├── 💻 ROLE ENTRY POINTS
│   └── apps/
│       ├── user/index.html       # Customer wrapper
│       ├── rider/index.html      # Rider wrapper
│       ├── merchant/index.html   # Merchant wrapper
│       └── admin/index.html      # Admin wrapper
│
├── 🧩 SHARED MODULES
│   └── modules/
│       ├── state.js              # App state utilities
│       ├── mapHelpers.js         # Map/geolocation logic
│       ├── cartHelpers.js        # Cart calculations
│       ├── riderHelpers.js       # Rider route math
│       └── merchantHelpers.js    # Merchant analytics
│
├── 📜 APP AND BACKEND
│   ├── script.js                 # Shared app logic
│   ├── modules/customer-auth.js  # Firebase Authentication and callable wrappers
│   └── functions/index.js        # Server-side catalog, ordering, and operations
│
├── 📚 DOCUMENTATION
│   ├── API_SPECIFICATION.md      # REST API endpoints (50+)
│   ├── BACKEND_SETUP.md          # Node.js backend guide
│   └── README.md                 # This file
│
└── 📦 CONFIG
    ├── package.json
    └── .gitignore
```

---

## ✨ Features

### User App 🛒
- Browse the live Firebase business catalog
- Search available products and categories
- Cart totals include quantities and selected add-ons
- Checkout confirms server-quoted prices and cash-on-delivery terms
- Guest order history and phone-based recovery
- Customer profile and order status notifications

### Rider App 🏍️
- Set availability through the server-backed rider account
- Share current device GPS while online
- Review assigned deliveries and accept, decline, or advance their status
- Open pickup and customer directions and contact details

### Merchant App 🏪
- View the server-backed live order inbox for the linked business
- Pause or enable customer ordering through the server

### Admin App 🛡️
- Create pending business and menu records through the server
- Provision merchant, rider, and admin sign-in accounts
- Activate ordering after business verification and account linkage
- View the Firebase business directory and dispatch ready orders to available riders

---

## 🎨 Design System

### Colors (Dark Mode)
- **Primary:** Teal (#18c9a5) - User app
- **Rider:** Blue (#3db7ff) - Rider app
- **Merchant:** Orange (#ffb648) - Merchant app
- **Admin:** Purple (#b78cff) - Admin app
- **Background:** Deep navy (#07151a)

### Typography
- **Font:** Inter, Segoe UI
- **Headlines:** Bold, -0.07em tracking
- **Body:** Regular, 1.7 line height

### Components
- Responsive grid layout
- Smooth animations and transitions
- Mobile-first design
- Accessibility-ready

---

## 🔌 App-Specific JavaScript Logic

Role pages embed the shared app rather than maintaining separate role-specific JavaScript bundles. Production catalog and business-directory reads, checkout pricing, merchant order operations, rider assignments, staff access, and dispatch use authenticated Firebase callable functions. Browser storage is not the source of truth for production catalog or order records.

---

## 📡 API Integration

The deployed app currently uses Firebase Authentication and Cloud Functions backed by Firestore. The REST endpoints described in [API_SPECIFICATION.md](API_SPECIFICATION.md) are an unimplemented design reference; they are not called by the application.

### Example Authentication Flow
```javascript
// Login
const response = await fetch('http://api.kirya.app/auth/login', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    email: 'user@example.com',
    password: 'password',
    role: 'user'
  })
});

const { token, user } = await response.json();
localStorage.setItem('auth_token', token);
```

### Example Order Creation
```javascript
// Create order
const order = await fetch('http://api.kirya.app/orders', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${token}`
  },
  body: JSON.stringify({
    restaurantId: 'merchant_xxx',
    items: cartItems,
    total: 51000,
    deliveryAddress: selectedAddress
  })
});
```

---

## 🛠️ Backend Development

### Quick Setup (Node.js + Express)

```bash
# Create backend project
mkdir kirya-backend
cd kirya-backend
npm init -y

# Install dependencies
npm install express dotenv sequelize pg cors helmet jsonwebtoken
```

See [BACKEND_SETUP.md](BACKEND_SETUP.md) for complete backend implementation guide including:
- Database schema (PostgreSQL)
- Authentication (JWT)
- API endpoints
- Error handling
- Rate limiting
- WebSocket setup

### Recommended Tech Stack
- **Backend:** Node.js + Express or Python + FastAPI
- **Database:** PostgreSQL + Redis
- **Auth:** JWT + bcrypt
- **Real-time:** WebSocket (Socket.io)
- **Maps:** Google Maps or Mapbox API
- **Payments:** Stripe or local gateway

---

## 🧪 Testing

### Manual Testing Checklist
- [ ] Landing page loads
- [ ] All role apps load
- [ ] User app state initializes
- [ ] Rider app can toggle status
- [ ] Merchant dashboard loads
- [ ] Admin metrics display
- [ ] Console shows no errors
- [ ] Responsive on mobile
- [ ] Dark theme applies correctly
- [ ] All links work

### Browser Console
Open DevTools (F12) to see:
- App initialization logs
- State management updates
- Mock data loading
- Notification events

---

## 📊 Statistics

| Metric | Value |
|--------|-------|
| Frontend Apps | 5 |
| HTML Pages | 6 |
| JavaScript Files | 9 |
| CSS Files | 2 |
| API Endpoints Documented | 50+ |
| Database Tables | 5+ |
| Lines of Code | 5000+ |

---

## 🚀 Deployment Guide

### Frontend Deployment (Vercel/Netlify)
```bash
# Build (no build step needed for static files)
# Just push to GitHub and connect to Vercel/Netlify

# Environment variables
REACT_APP_API_URL=https://api.kirya.app
```

### Backend Deployment (Heroku/AWS)
```bash
# Docker deployment
docker build -t kirya-backend .
docker run -p 3000:3000 kirya-backend

# Heroku deployment
heroku create kirya-api
git push heroku main

# Environment variables
NODE_ENV=production
JWT_SECRET=your_production_secret
DB_URL=postgresql://...
```

---

## 📖 Documentation Files

| File | Purpose |
|------|---------|
| [API_SPECIFICATION.md](API_SPECIFICATION.md) | Complete REST API documentation with 50+ endpoints |
| [BACKEND_SETUP.md](BACKEND_SETUP.md) | Node.js backend implementation guide |
| [README.md](README.md) | Original project README |

---

## 🔐 Security Features

- ✅ JWT token authentication
- ✅ Password hashing (bcrypt)
- ✅ CORS protection
- ✅ Rate limiting
- ✅ SQL injection prevention
- ✅ XSS protection
- ✅ HTTPS/SSL required
- ✅ Role-based access control

---

## 💡 Design Principles

1. **Separation of Concerns** - Each role has its own app
2. **Reusability** - Shared design system and utilities
3. **Scalability** - Modular architecture
4. **Responsiveness** - Mobile-first design
5. **Accessibility** - Semantic HTML, proper contrast
6. **Performance** - Optimized assets, lazy loading
7. **Maintainability** - Clear code organization

---

## 🤝 Contributing

1. Follow the existing code structure
2. Use the shared design system
3. Keep role-specific logic in separate files
4. Document new features
5. Test across browsers
6. Update API docs if adding endpoints

---

## 📞 Support

### For Frontend Issues
- Check browser console for errors
- Verify all files are in correct directories
- Test with `python3 -m http.server`
- Review app-specific `app.js` files

### For Backend Questions
- See `API_SPECIFICATION.md` for endpoint details
- Follow `BACKEND_SETUP.md` for implementation
- Check database schema examples
- Review error handling patterns

---

## 🎯 Roadmap

### Phase 1: ✅ Frontend Architecture
- ✅ Separate role-based apps
- ✅ Unified design system
- ✅ App-specific logic
- ✅ Documentation

### Phase 2: 🔄 Backend Development
- [ ] REST API implementation
- [ ] Database schema
- [ ] Authentication
- [ ] Payment integration

### Phase 3: 🔄 Integration
- [ ] Frontend ↔ Backend connection
- [ ] Real-time features
- [ ] Push notifications
- [ ] Analytics

### Phase 4: 🔄 Production
- [ ] Performance optimization
- [ ] Security hardening
- [ ] Load testing
- [ ] Deployment automation

---

## 📄 License

This project is open source. Use, modify, and distribute as needed.

---

## 🏆 Highlights

✨ **Production-Ready Architecture** - Scalable from day one  
🎨 **Premium Dark UI** - Modern, polished design  
📱 **Fully Responsive** - Mobile-friendly on all devices  
⚡ **Zero Dependencies** - Vanilla JS, no frameworks  
🔌 **Backend-Ready** - Complete API specification  
📚 **Well Documented** - API specs and setup guides  

---

## 🚀 Get Started Now!

```bash
# 1. Start server
python3 -m http.server 8000

# 2. Open browser
# http://localhost:8000/landing.html

# 3. Explore apps
# Click through each role to see the features
```

**Happy shipping! 🚚**

---

**Last Updated:** 2026-08-30  
**Project Status:** Production Ready  
**Frontend Version:** 1.0.0  
**API Version:** v1  
**Architecture:** Microservices-ready
