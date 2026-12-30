
import { appState, ui } from './modules/state.js';
import { updateAddressSummary } from './modules/mapHelpers.js';
import {
    computeCartSummary,
    formatCurrency,
    getCartItemTotal
} from './modules/cartHelpers.js';
import { initializeFirebase } from './modules/firebase.js';
import { MAX_IMAGE_UPLOAD_BYTES, prepareImageForUpload } from './modules/image-optimization.js';
import { openFormModal, renderPageHeaderToolbar } from './modules/page-header-toolbar.js';

const appVersion = document.querySelector('meta[name="application-version"]')?.content;
if (appVersion) {
    document.querySelectorAll('#appVersion, #splashAppVersion').forEach(label => {
        label.textContent = `Version ${appVersion}`;
    });
}

function renderMerchantLiveDashboard(orders) {
    merchantDashboardOrders = orders;
    const rangeSelect = document.getElementById('merchantDashboardRange');
    if (rangeSelect && rangeSelect.dataset.bound !== 'true') {
        rangeSelect.dataset.bound = 'true';
        rangeSelect.addEventListener('change', () => renderMerchantLiveDashboard(merchantDashboardOrders));
    }
    const range = Number(rangeSelect?.value || 7);
    const start = Date.now() - range * 24 * 60 * 60 * 1000;
    const rangeOrders = orders.filter(order => new Date(order.createdAt || 0).getTime() >= start);
    const delivered = rangeOrders.filter(order => order.status === 'delivered');
    const revenue = delivered.reduce((sum, order) => sum + (Number(order.total) || 0), 0);
    const needsAction = rangeOrders.filter(order => ['new','preparing','ready'].includes(order.status)).length;
    const assignments = rangeOrders.filter(order => ['offered','accepted','picked-up','in-transit'].includes(order.status)).length;
    const cancelled = rangeOrders.filter(order => ['cancelled','incident','failed'].includes(order.status)).length;
    const set = (id,value) => { const element=document.getElementById(id); if(element) element.textContent=value; };
    set('merchantLiveOrdersToday', String(rangeOrders.length));
    set('merchantLiveRevenue', formatMerchantCurrency(revenue));
    set('merchantLiveNeedsAction', String(needsAction));
    set('merchantLiveAssignments', String(assignments));
    set('merchantLiveCancelled', String(cancelled));
    set('merchantLiveMenuCount', String(merchantMenuItems.filter(item => item.active).length));
    set('merchantDashboardUpdated', `Cloud refreshed ${new Date().toLocaleTimeString('en-UG')}`);
    const days = Array.from({length:range},(_,index) => {
        const date=new Date(); date.setDate(date.getDate()-(range-index-1)); return date.toDateString();
    });
    const values = days.map(day => rangeOrders.filter(order => new Date(order.createdAt || 0).toDateString() === day).length);
    const svg=document.getElementById('merchantOrderTrendSvg');
    if(svg) {
        const max=Math.max(...values,1), points=values.map((value,index)=>[22+index*(596/Math.max(values.length-1,1)),198-(value/max*170)]);
        const path=points.map((point,index)=>`${index?'L':'M'}${point[0]},${point[1]}`).join(' ');
        svg.innerHTML=`<defs><linearGradient id="merchantTrend" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#2563eb" stop-opacity=".28"/><stop offset="1" stop-color="#2563eb" stop-opacity="0"/></linearGradient></defs><path d="${path} L618,198 L22,198 Z" fill="url(#merchantTrend)"/><path d="${path}" fill="none" stroke="#2563eb" stroke-width="4" stroke-linecap="round"/>${points.map((point,index)=>`<circle cx="${point[0]}" cy="${point[1]}" r="4" fill="#2563eb"><title>${days[index]}: ${values[index]} orders</title></circle>`).join('')}`;
    }
    const counts={}; rangeOrders.forEach(order=>{const status=order.status||'unknown'; counts[status]=(counts[status]||0)+1;});
    const colors=['#2563eb','#059669','#f59e0b','#ef4444','#8b5cf6','#64748b'];
    let cursor=0; const segments=Object.entries(counts).map(([status,count],index)=>{const start=cursor; cursor+=count/Math.max(rangeOrders.length,1)*100; return `${colors[index%colors.length]} ${start}% ${cursor}%`;});
    const chart=document.getElementById('merchantStatusChart'); if(chart) chart.style.background=rangeOrders.length?`conic-gradient(${segments.join(',')})`:'#e2e8f0';
    const legend=document.getElementById('merchantStatusLegend'); if(legend) legend.innerHTML=Object.entries(counts).map(([status,count],index)=>`<span><i style="background:${colors[index%colors.length]}"></i>${escapeHtml(status)} · ${count}</span>`).join('')||'<span>No orders</span>';
    const alerts=[];
    const readyNoRider=rangeOrders.filter(order=>order.status==='ready').length;
    if(readyNoRider) alerts.push({tone:'warning',icon:'!',title:`${readyNoRider} ready order${readyNoRider===1?'':'s'} need a rider`,detail:'Review the live queue and rider assignment.'});
    const late=rangeOrders.filter(order=>['new','preparing','ready','offered','accepted','picked-up','in-transit'].includes(order.status)&&Date.now()-new Date(order.updatedAt||order.createdAt||0).getTime()>30*60*1000).length;
    if(late) alerts.push({tone:'danger',icon:'!',title:`${late} late order${late===1?'':'s'}`,detail:'Orders have exceeded the 30-minute SLA.'});
    if(cancelled) alerts.push({tone:'danger',icon:'×',title:`${cancelled} cancelled / failed order${cancelled===1?'':'s'}`,detail:'Review exception records and customer impact.'});
    const alertHost=document.getElementById('merchantLiveAlerts');
    if(alertHost) alertHost.innerHTML=alerts.length?alerts.map(alert=>`<div class="merchant-live-alert ${alert.tone}"><span class="merchant-live-alert-icon">${alert.icon}</span><div><strong>${escapeHtml(alert.title)}</strong><small>${escapeHtml(alert.detail)}</small></div></div>`).join(''):'<div class="merchant-live-alert info"><span class="merchant-live-alert-icon">✓</span><div><strong>No live alerts</strong><small>Operations are clear.</small></div></div>';
    const alertCount=document.getElementById('merchantAlertCount');if(alertCount)alertCount.textContent=String(alerts.length);
    const recent=document.getElementById('merchantRecentOrdersBody');
    if(recent) recent.innerHTML=[...rangeOrders].sort((a,b)=>new Date(b.createdAt||0)-new Date(a.createdAt||0)).slice(0,8).map(order=>{const ageMs=Date.now()-new Date(order.createdAt||0).getTime();const age=ageMs<3600000?`${Math.max(0,Math.floor(ageMs/60000))}m`:`${Math.floor(ageMs/3600000)}h`;return `<tr><td>${escapeHtml(order.id)}</td><td>${formatMerchantCurrency(order.total)}</td><td>${escapeHtml(order.status||'unknown')}</td><td>${age}</td></tr>`;}).join('')||'<tr><td colspan="4">No orders in range.</td></tr>';
    const menuItems=merchantMenuItems||[];
    const active=menuItems.filter(item=>item.active).length;
    const inStock=menuItems.filter(item=>item.active&&item.inStock!==false).length;
    const menuHealth=document.getElementById('merchantMenuHealth');
    if(menuHealth) menuHealth.innerHTML=[['Active items',active,menuItems.length],['In stock',inStock,menuItems.length],['Ready catalogue',inStock,Math.max(menuItems.length,1)]].map(([label,value,total])=>`<div class="merchant-menu-health-row"><span>${label}</span><i style="--health:${Math.round(value/Math.max(total,1)*100)}%"></i><strong>${value}</strong></div>`).join('');
    const score=document.getElementById('merchantMenuHealthScore');if(score)score.textContent=`${menuItems.length?Math.round(inStock/menuItems.length*100):0}%`;
    document.getElementById('merchantRecentOrdersViewAll')?.addEventListener('click',()=>navigateMerchantView('orders'),{once:true});
    document.getElementById('merchantDashboardExport')?.addEventListener('click',()=>{
        const csv=[['Order','Status','Total','Created','Area'].join(','),...rangeOrders.map(order=>[order.id,order.status||'',order.total||0,order.createdAt||'',order.deliveryLocationTown||order.deliveryLocationDistrict||order.deliveryAddress||''].map(value=>`"${String(value).replace(/"/g,'""')}"`).join(','))].join('\n');
        const link=document.createElement('a');link.href=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));link.download=`merchant-orders-${new Date().toISOString().slice(0,10)}.csv`;link.click();URL.revokeObjectURL(link.href);
    },{once:true});
}

function highlightNotificationOrder(orderId) {
    const target = document.querySelector(`[data-order-id="${CSS.escape(orderId)}"]`);
    if (!target) return;
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    target.classList.add('notification-order-highlight');
    window.setTimeout(() => target.classList.remove('notification-order-highlight'), 4000);
}

function renderRiderLiveDashboard(orders, status) {
    const today=new Date().toDateString();
    const completed=orders.filter(order=>order.status==='delivered' && new Date(order.updatedAt||order.createdAt||0).toDateString()===today);
    const active=orders.filter(order=>['offered','accepted','picked-up','in-transit'].includes(order.status)).length;
    const offers=orders.filter(order=>order.status==='offered').length;
    const commission=completed.reduce((sum,order)=>sum+(Number(order.commissionAmount)||0),0);
    const late=orders.filter(order=>['accepted','picked-up','in-transit'].includes(order.status)&&Date.now()-new Date(order.updatedAt||order.createdAt||0).getTime()>30*60*1000).length;
    const set=(id,value)=>{const element=document.getElementById(id);if(element)element.textContent=value;};
    set('riderLiveActive',String(active)); set('riderLiveCompleted',String(completed.length)); set('riderLiveOffers',String(offers));
    set('riderLiveCommission',formatMerchantCurrency(commission)); set('riderLiveLate',String(late));
    set('riderLiveAvailability',status?.availability==='online'?'Online':'Offline');
    set('riderDashboardUpdated',`Cloud refreshed ${new Date().toLocaleTimeString('en-UG')}`);
    const days=Array.from({length:7},(_,index)=>{const date=new Date();date.setDate(date.getDate()-(6-index));return date.toDateString();});
    const values=days.map(day=>orders.filter(order=>order.status==='delivered'&&new Date(order.updatedAt||order.createdAt||0).toDateString()==day).length);
    const svg=document.getElementById('riderTripTrendSvg'); if(svg){const max=Math.max(...values,1),points=values.map((value,index)=>[22+index*99.3,198-(value/max*170)]),path=points.map((p,i)=>`${i?'L':'M'}${p[0]},${p[1]}`).join(' ');svg.innerHTML=`<defs><linearGradient id="riderTrend" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#059669" stop-opacity=".28"/><stop offset="1" stop-color="#059669" stop-opacity="0"/></linearGradient></defs><path d="${path} L618,198 L22,198 Z" fill="url(#riderTrend)"/><path d="${path}" fill="none" stroke="#059669" stroke-width="4" stroke-linecap="round"/>${points.map((p,i)=>`<circle cx="${p[0]}" cy="${p[1]}" r="4" fill="#059669"><title>${days[i]}: ${values[i]} trips</title></circle>`).join('')}`;}
    const counts={};orders.forEach(order=>{const statusName=order.status||'unknown';counts[statusName]=(counts[statusName]||0)+1;});
    const colors=['#2563eb','#059669','#f59e0b','#ef4444','#8b5cf6','#64748b'];let cursor=0;const segments=Object.entries(counts).map(([name,count],index)=>{const start=cursor;cursor+=count/Math.max(orders.length,1)*100;return `${colors[index%colors.length]} ${start}% ${cursor}%`;});
    const chart=document.getElementById('riderStatusChart');if(chart)chart.style.background=orders.length?`conic-gradient(${segments.join(',')})`:'#e2e8f0';
    const legend=document.getElementById('riderStatusLegend');if(legend)legend.innerHTML=Object.entries(counts).map(([name,count],index)=>`<span><i style="background:${colors[index%colors.length]}"></i>${escapeHtml(name)} · ${count}</span>`).join('')||'<span>No deliveries</span>';
}

const appActivityStatus = document.getElementById('appActivityStatus');
const appActivities = new Map();
let nextAppActivityId = 0;

function beginAppActivity(message) {
    if (!appActivityStatus) return () => {};
    const activityId = ++nextAppActivityId;
    appActivities.set(activityId, message);
    appActivityStatus.lastElementChild.textContent = message;
    appActivityStatus.hidden = false;
    let ended = false;
    return () => {
        if (ended) return;
        ended = true;
        appActivities.delete(activityId);
        const currentMessages = [...appActivities.values()];
        const currentMessage = currentMessages[currentMessages.length - 1];
        if (currentMessage) {
            appActivityStatus.lastElementChild.textContent = currentMessage;
        } else {
            appActivityStatus.hidden = true;
        }
    };
}

async function withAppActivity(message, operation) {
    const finishActivity = beginAppActivity(message);
    try {
        return await operation();
    } finally {
        finishActivity();
    }
}

if (window.top === window) {
    import('./modules/pwa.js').catch(error => {
        console.error('Unable to initialize the Ingofood install/update features.', error);
    });
}

initializeFirebase().catch(error => {
    console.error('Firebase initialization failed; the app will continue without Analytics.', error);
});

// --- Shared app state ---

let map = appState.map;
let marker = appState.marker;
let cart = appState.cart;
let favorites = appState.favorites;
let allergyNotes = appState.allergyNotes;
let recipientDetails = appState.recipientDetails;
let userPhoneNumber = appState.userPhoneNumber;
let selectedPaymentMethod = appState.selectedPaymentMethod;
let tipPercentage = appState.tipPercentage;
let dailySalesChartInstance = appState.dailySalesChartInstance;
let topItemsChartInstance = appState.topItemsChartInstance;
let orderStatusChartInstance;
let menuAvailabilityChartInstance;
let customerCatalogVendors = [];
let customerCatalogError = false;
let customerCategories = [];
let customerCategoriesLoaded = false;
let customerCategoryDirectoryError = false;
let customerCategoryLoadPromise;
let adminCategories = [];
let adminCategoriesLoaded = false;
let adminCategoryDirectoryError = false;
let adminCategoryLoadPromise;
let globalMenuItems = [];
let merchantGlobalMenuTemplates = [];
let deliveryLocationNodes = [];
let deliveryLocationDirectoryLoading = false;
let deliveryLocationDirectoryLoaded = false;
let deliveryLocationDirectoryError = false;
let adminDeliveryLocationNodes = [];
let adminDeliveryLocationDirectoryLoaded = false;
let adminDeliveryLocationLoadPromise;
let adminDeliveryLocationLoadError = false;
let checkoutOrderQuote = null;
let checkoutQuoteFingerprint = '';
let pendingOrderRecoveryPhone = '';
let merchantDashboardOrders = [];

function trackConversionEvent(event, details = {}) {
    void import('./modules/customer-auth.js')
        .then(api => api.recordConversionEvent(event, details))
        .catch(error => console.warn('Unable to record conversion event.', error));
}

const lastScreenStoragePrefix = 'kiryaLastScreen:';
const deliveryLocationStorageKey = 'kiryaDeliveryLocation';
const adminUsersStorageKey = 'kiryaAdminUsers';
const adminSettingsStorageKey = 'kiryaAdminSettings';
const legacyPrototypeStorageKey = 'kiryaPrototypeDataClearedV1';
const legacyPrototypeCollectionKeys = [
    'kiryaMarketplaceOffers',
    'kiryaAdminVendors',
    'kiryaAdminUsers',
    'kiryaAdminVendorProducts',
    'kiryaMerchantMenu',
    'kiryaMerchantActiveOrders',
    'kiryaMerchantPastOrders',
    'kiryaMerchantCustomers',
    'kiryaMerchantPartners',
    'kiryaMerchantDeliveries',
    'kiryaRiderLiveLocations',
    'kiryaRiderPartnerId'
];

try {
    if (localStorage.getItem(legacyPrototypeStorageKey) !== 'complete') {
        legacyPrototypeCollectionKeys.forEach(key => localStorage.removeItem(key));
        localStorage.setItem(legacyPrototypeStorageKey, 'complete');
    }
} catch (error) {
    console.error('Unable to clear legacy browser records.', error);
    showToast('Legacy browser records could not be cleared from this browser.');
}

const defaultAdminSettings = {
    deliveryFee: 0,
    minimumOrder: 0,
    requireRiderVerification: true
};
let adminSettings = (() => {
    return { ...defaultAdminSettings };
})();
function isRiderVerificationRequired() {
    return adminSettings.requireRiderVerification !== false;
}
function riderIsVerified(partner) {
    return !isRiderVerificationRequired() || partner?.verificationStatus === 'verified';
}
let suppressLastScreenWrites = false;
let deliveryLocationStep = 0;
let pendingDeliveryLocation = {};
let editingAdminUserId = null;
let editingAdminRiderId = null;
let returnToCheckoutAfterAddressEdit = false;

const deliveryLocationSteps = [
    { key: 'region', label: 'Region', title: 'Choose your region', hint: '' },
    { key: 'district', label: 'District', title: 'Choose your district', hint: 'Choose a district in your selected region.' },
    { key: 'town', label: 'Town / city', title: 'Choose your town or city', hint: 'Select the town or city closest to your delivery address.' },
    { key: 'landmark', label: 'Landmark', title: 'Choose a nearby landmark', hint: 'Pick a familiar place near your delivery address.' },
    { key: 'details', label: 'Directions', title: 'Add delivery directions', hint: 'Give the rider a more exact place to deliver your order.' }
];

function getSavedDeliveryLocation() {
    try {
        const savedLocation = JSON.parse(localStorage.getItem(deliveryLocationStorageKey) || 'null');
        return savedLocation?.fullAddress ? savedLocation : null;
    } catch (error) {
        console.warn('Unable to read the saved delivery address.', error);
        return null;
    }
}

function normalizeGoogleMapsLink(value) {
    const link = String(value || '').trim();
    if (!link) return '';
    try {
        const url = new URL(link);
        const hostname = url.hostname.toLocaleLowerCase();
        const isGoogleMapsHost =
            hostname === 'maps.app.goo.gl' ||
            hostname === 'maps.google.com' ||
            (['google.com', 'www.google.com'].includes(hostname) && /^\/maps(?:\/|$)/.test(url.pathname)) ||
            (hostname === 'goo.gl' && /^\/maps(?:\/|$)/.test(url.pathname));
        if (url.protocol !== 'https:' || url.username || url.password || url.port || !isGoogleMapsHost) return null;
        return url.href;
    } catch {
        return null;
    }
}

function setDeliveryLocationAddress(location) {
    const selectedAddress = document.getElementById('selectedAddress');
    if (selectedAddress) selectedAddress.textContent = location?.fullAddress || 'Select a location on the map';
    const entryLabel = document.getElementById('deliveryEntryLabel');
    if (entryLabel) entryLabel.textContent = location?.shortAddress || 'Enter delivery address';
    updateSelectedAddressCard();
}

function hideDeliveryLocationPicker(focusTarget) {
    const picker = document.getElementById('deliveryLocationScreen');
    if (focusTarget instanceof HTMLElement) focusTarget.focus({ preventScroll: true });
    picker.inert = true;
    picker.setAttribute('aria-hidden', 'true');
    picker.classList.remove('active');
}

function getProductPhotoSource(image) {
    const rawImage = String(image || '').trim();
    if (!rawImage) return '';
    if (/^data:image\/(?:jpeg|png|webp);base64,/i.test(rawImage)) return rawImage;
    if (/^https?:\/\//i.test(rawImage)) {
        try {
            return ['http:', 'https:'].includes(new URL(rawImage).protocol) ? rawImage : '';
        } catch {
            return '';
        }
    }
    if (/^(?:\/|\.{1,2}\/|assets\/)/i.test(rawImage) ||
        /^[\w.-]+(?:\/[\w.-]+)*\.(?:avif|gif|jpe?g|png|webp)(?:[?#].*)?$/i.test(rawImage)) {
        try {
            return ['http:', 'https:'].includes(new URL(rawImage, window.location.href).protocol) ? rawImage : '';
        } catch {
            return '';
        }
    }
    return '';
}

function isValidProductPhotoUrl(value) {
    const image = String(value || '').trim();
    if (!image || /^data:image\/(?:jpeg|png|webp);base64,/i.test(image)) return true;
    try {
        return ['http:', 'https:'].includes(new URL(image, window.location.href).protocol);
    } catch {
        return false;
    }
}

function readImageAsDataUrl(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.addEventListener('load', () => {
            if (typeof reader.result === 'string') resolve(reader.result);
            else reject(new Error('The selected photo could not be read.'));
        }, { once: true });
        reader.addEventListener('error', () => reject(reader.error || new Error('The selected photo could not be read.')), { once: true });
        reader.readAsDataURL(file);
    });
}

function bindProductPhotoUpload({ inputId, imageInputId, statusId, saveButtonId, updatePreview }) {
    const fileInput = document.getElementById(inputId);
    const imageInput = document.getElementById(imageInputId);
    const status = document.getElementById(statusId);
    const saveButton = document.getElementById(saveButtonId);
    if (!fileInput || !imageInput || !status || !saveButton) return;

    fileInput.addEventListener('change', async event => {
        const file = event.currentTarget.files?.[0];
        if (!file) return;
        fileInput.disabled = true;
        saveButton.disabled = true;
        status.textContent = `Preparing ${file.name}…`;
        try {
            const optimizedImage = await prepareImageForUpload(file);
            if (optimizedImage.size > MAX_IMAGE_UPLOAD_BYTES) {
                throw new Error('The photo must be 1 MB or smaller after compression.');
            }
            imageInput.value = await readImageAsDataUrl(optimizedImage);
            updatePreview(imageInput.value);
            status.textContent = `Photo ready (${Math.ceil(optimizedImage.size / 1024)} KB, maximum 1 MB).`;
        } catch (error) {
            console.error('Unable to prepare the product photo.', error);
            const message = error.message || 'The product photo could not be prepared.';
            status.textContent = message;
            showToast(message);
        } finally {
            fileInput.value = '';
            fileInput.disabled = false;
            saveButton.disabled = false;
        }
    });
}

function getVendorCardPhoto(vendor) {
    return getProductPhotoSource(vendor?.profilePhotoUrl || vendor?.image);
}

function getDeliveryLocationHierarchy() {
    const nodesById = new Map(deliveryLocationNodes.map(node => [node.id, node]));
    const activeChain = node => {
        let current = node;
        while (current) {
            if (current.active !== true) return false;
            if (!current.parentId) return current.type === 'region';
            current = nodesById.get(current.parentId);
        }
        return false;
    };
    const visibleNodes = deliveryLocationNodes.filter(activeChain);
    const childrenOf = (parentId, types) => visibleNodes
        .filter(node => node.parentId === parentId && types.includes(node.type))
        .sort((first, second) => first.name.localeCompare(second.name));
    return visibleNodes.filter(node => node.type === 'region').map(region => ({
        id: region.id,
        name: region.name,
        districts: childrenOf(region.id, ['district']).map(district => ({
            id: district.id,
            name: district.name,
            towns: childrenOf(district.id, ['town', 'city']).map(town => ({
                id: town.id,
                name: town.name,
                landmarks: childrenOf(town.id, ['landmark']).map(landmark => landmark.name)
            }))
        }))
    })).sort((first, second) => first.name.localeCompare(second.name));
}

async function loadCustomerDeliveryLocationDirectory() {
    if (deliveryLocationDirectoryLoading) return;
    deliveryLocationDirectoryLoading = true;
    deliveryLocationDirectoryError = false;
    try {
        const { listCustomerDeliveryLocations } = await import('./modules/customer-auth.js');
        deliveryLocationNodes = await listCustomerDeliveryLocations();
        deliveryLocationDirectoryLoaded = true;
        deliveryLocationDirectoryError = false;
        if (typeof merchantProfile !== 'undefined') {
            populateVendorLocationFields(merchantProfile.location || {});
            renderVendorServiceAreaOptions(merchantProfile.serviceAreas || []);
            renderMerchantWeeklyHours();
            document.getElementById('merchantDeliveryFee').value = merchantProfile.deliveryFee ?? 0;
            document.getElementById('merchantMinimumOrder').value = merchantProfile.minimumOrder ?? 0;
            document.getElementById('merchantPrepTime').value = merchantProfile.prepTimeMinutes ?? 30;
        }
        renderHomeRestaurants();
        if (document.getElementById('deliveryLocationScreen')?.classList.contains('active')) {
            renderDeliveryLocationPicker();
        }
    } catch (error) {
        deliveryLocationDirectoryError = true;
        if (document.getElementById('deliveryLocationScreen')?.classList.contains('active')) {
            renderDeliveryLocationPicker();
        }
        throw error;
    } finally {
        deliveryLocationDirectoryLoading = false;
    }
}

function getDeliveryLocationOptions() {
    const hierarchy = getDeliveryLocationHierarchy();
    if (deliveryLocationStep === 0) return hierarchy;
    const region = hierarchy.find(option => option.name === pendingDeliveryLocation.region);
    if (deliveryLocationStep === 1) return region?.districts || [];
    const district = region?.districts.find(option => option.name === pendingDeliveryLocation.district);
    if (deliveryLocationStep === 2) return district?.towns || [];
    const town = district?.towns.find(option => option.name === pendingDeliveryLocation.town);
    if (deliveryLocationStep === 3) return (town?.landmarks || []).map(name => ({ name }));
    return [];
}

function renderDeliveryLocationPicker() {
    const step = deliveryLocationSteps[deliveryLocationStep];
    const isDetailsStep = step.key === 'details';
    const panel = document.querySelector('.delivery-location-panel');
    const title = document.getElementById('deliveryLocationTitle');
    const hint = document.getElementById('deliveryLocationHint');
    const options = document.getElementById('deliveryLocationOptions');
    const details = document.getElementById('deliveryLocationDetails');
    const searchInput = document.getElementById('deliveryLocationSearch');
    const search = document.querySelector('.delivery-location-search');
    const backButton = document.getElementById('deliveryLocationBackBtn');
    const progress = document.getElementById('deliveryLocationProgress');
    const progressBar = document.getElementById('deliveryLocationProgressBar');
    const stepCount = document.getElementById('deliveryLocationStepCount');
    const progressText = document.getElementById('deliveryLocationProgressText');
    const stepList = document.getElementById('deliveryLocationSteps');
    const breadcrumb = document.getElementById('deliveryLocationBreadcrumb');

    title.textContent = step.title;
    hint.textContent = step.hint;
    hint.hidden = !step.hint;
    panel.classList.toggle('is-details-step', isDetailsStep);
    options.hidden = isDetailsStep;
    details.hidden = !isDetailsStep;
    search.hidden = isDetailsStep;
    backButton.hidden = deliveryLocationStep === 0 && !getSavedDeliveryLocation();
    const currentStep = deliveryLocationStep + 1;
    const totalSteps = deliveryLocationSteps.length;
    const completionPercentage = Math.round((currentStep / totalSteps) * 100);
    const currentStepTitle = isDetailsStep ? 'Confirm delivery location' : step.title;
    progress.style.width = `${completionPercentage}%`;
    stepCount.textContent = `Step ${currentStep} of ${totalSteps}`;
    progressText.textContent = `${completionPercentage}% complete`;
    progressBar.setAttribute('aria-valuenow', String(currentStep));
    progressBar.setAttribute('aria-valuetext', `Step ${currentStep} of ${totalSteps}: ${currentStepTitle}`);
    stepList.replaceChildren(...deliveryLocationSteps.map((locationStep, index) => {
        const item = document.createElement('li');
        item.className = 'delivery-location-step';
        item.classList.toggle('is-complete', index < deliveryLocationStep);
        item.classList.toggle('is-current', index === deliveryLocationStep);

        const marker = document.createElement('span');
        marker.className = 'delivery-location-step-marker';
        marker.textContent = index < deliveryLocationStep ? '✓' : String(index + 1);

        const label = document.createElement('span');
        label.className = 'delivery-location-step-label';
        label.textContent = locationStep.label;

        item.append(marker, label);
        return item;
    }));
    breadcrumb.textContent = [
        pendingDeliveryLocation.region,
        pendingDeliveryLocation.district,
        pendingDeliveryLocation.town,
        pendingDeliveryLocation.landmark
    ].filter(Boolean).join('  ·  ');
    breadcrumb.hidden = !breadcrumb.textContent;

    if (isDetailsStep) {
        title.textContent = 'Confirm delivery location';
        document.getElementById('deliveryLocationLandmark').textContent =
            `${pendingDeliveryLocation.landmark}, ${pendingDeliveryLocation.town}`;
        return;
    }

    searchInput.placeholder = `Search ${step.key === 'town' ? 'towns or cities' : `${step.key}s`}`;
    const query = searchInput.value.trim().toLocaleLowerCase();
    options.replaceChildren();
    if (!deliveryLocationDirectoryLoaded || deliveryLocationDirectoryError) {
        const message = document.createElement('p');
        message.className = 'admin-delivery-location-empty';
        message.textContent = deliveryLocationDirectoryError
            ? 'Delivery locations could not be loaded. Try again.'
            : 'Loading delivery locations…';
        options.appendChild(message);
        if (deliveryLocationDirectoryError) {
            const retryButton = document.createElement('button');
            retryButton.type = 'button';
            retryButton.className = 'delivery-location-option';
            retryButton.textContent = 'Retry';
            retryButton.addEventListener('click', () => {
                deliveryLocationDirectoryLoaded = false;
                loadCustomerDeliveryLocationDirectory().catch(error => {
                    console.error('Unable to reload delivery locations.', error);
                });
            });
            options.appendChild(retryButton);
        }
        return;
    }
    getDeliveryLocationOptions()
        .filter(option => option.name.toLocaleLowerCase().includes(query))
        .forEach(option => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'delivery-location-option';
            button.setAttribute('role', 'option');
            const icon = document.createElement('span');
            icon.className = 'delivery-location-option-icon';
            icon.setAttribute('aria-hidden', 'true');
            icon.textContent = {
                region: '🗺️',
                district: '🏘️',
                town: '🏙️',
                landmark: '📍'
            }[step.key];
            const label = document.createElement('span');
            label.className = 'delivery-location-option-label';
            label.textContent = step.key === 'region' ? `${option.name} Uganda` : option.name;
            button.append(icon, label);
            button.addEventListener('click', () => selectDeliveryLocationOption(option.name));
            options.appendChild(button);
        });
    if (!options.childElementCount) {
        const empty = document.createElement('p');
        empty.className = 'admin-delivery-location-empty';
        empty.textContent = query ? 'No matching locations found.' : 'No delivery locations are currently available.';
        options.appendChild(empty);
    }
}

function animateDeliveryLocationStepChange(direction) {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const offset = direction === 'forward' ? 12 : -12;
    [
        document.querySelector('.delivery-location-copy'),
        document.getElementById('deliveryLocationHint'),
        document.getElementById('deliveryLocationBreadcrumb'),
        document.querySelector('.delivery-location-search'),
        document.getElementById('deliveryLocationOptions'),
        document.getElementById('deliveryLocationDetails')
    ].filter(element => element && !element.hidden).forEach((element, index) => {
        element.animate(
            [
                { opacity: 0, transform: `translateX(${offset}px)` },
                { opacity: 1, transform: 'translateX(0)' }
            ],
            {
                duration: 240,
                delay: Math.min(index * 24, 72),
                easing: 'cubic-bezier(.2,.75,.25,1)'
            }
        );
    });
}

function selectDeliveryLocationOption(name) {
    const key = deliveryLocationSteps[deliveryLocationStep].key;
    pendingDeliveryLocation[key] = name;
    const currentIndex = deliveryLocationSteps.findIndex(step => step.key === key);
    deliveryLocationSteps.slice(currentIndex + 1).forEach(step => {
        delete pendingDeliveryLocation[step.key];
    });
    deliveryLocationStep += 1;
    document.getElementById('deliveryLocationSearch').value = '';
    renderDeliveryLocationPicker();
    animateDeliveryLocationStepChange('forward');
}

function openDeliveryLocationPicker() {
    pendingDeliveryLocation = {};
    deliveryLocationStep = 0;
    document.getElementById('deliveryGoogleMapsLink').value = getSavedDeliveryLocation()?.googleMapsLink || '';
    document.getElementById('home').style.display = 'none';
    document.getElementById('mapScreen').style.display = 'none';
    document.getElementById('newHomeScreen').classList.remove('active');
    const picker = document.getElementById('deliveryLocationScreen');
    picker.inert = false;
    picker.setAttribute('aria-hidden', 'false');
    picker.classList.add('active');
    renderDeliveryLocationPicker();
    if (!deliveryLocationDirectoryLoaded && !deliveryLocationDirectoryLoading) {
        loadCustomerDeliveryLocationDirectory().catch(error => {
            console.error('Unable to load delivery locations.', error);
            showToast('Delivery locations could not be loaded. Please try again.');
        });
    }
    document.getElementById('deliveryLocationSearch').focus({ preventScroll: true });
    rememberLastScreen('addressPicker');
}

function showDeliveryHome() {
    const savedLocation = getSavedDeliveryLocation();
    if (!savedLocation) {
        openDeliveryLocationPicker();
        return;
    }
    setDeliveryLocationAddress(savedLocation);
    document.getElementById('home').style.display = 'none';
    document.getElementById('mapScreen').style.display = 'none';
    document.getElementById('newHomeScreen').classList.add('active');
    setCustomerBottomNavActive('home');
    renderHomeRestaurants();
    hideDeliveryLocationPicker(document.getElementById('selectedAddressCard'));
}

function showDeliveryLanding() {
    document.getElementById('mapScreen').style.display = 'none';
    document.getElementById('newHomeScreen').classList.remove('active');
    document.getElementById('home').style.display = 'block';
    hideDeliveryLocationPicker(document.getElementById('openDeliveryLocationBtn'));
}

function closeDeliveryLocationPicker() {
    if (!getSavedDeliveryLocation()) return;
    showDeliveryHome();
    if (returnToCheckoutAfterAddressEdit) {
        resumeCheckoutAfterAddressEdit();
    } else {
        rememberLastScreen('newHome');
    }
}

function saveDeliveryLocation() {
    const details = document.getElementById('deliveryAddressDetails').value.trim();
    const mapLinkInput = document.getElementById('deliveryGoogleMapsLink');
    const googleMapsLink = normalizeGoogleMapsLink(mapLinkInput.value);
    if (googleMapsLink === null) {
        showToast('Enter a valid Google Maps link, such as a shared map pin or live location.');
        mapLinkInput.focus();
        return;
    }
    const shortAddress = `${pendingDeliveryLocation.landmark}, ${pendingDeliveryLocation.town}`;
    const savedLocation = {
        ...pendingDeliveryLocation,
        details,
        googleMapsLink,
        shortAddress,
        fullAddress: [details, shortAddress, pendingDeliveryLocation.district, pendingDeliveryLocation.region, 'Uganda']
            .filter(Boolean)
            .join(', '),
        savedAt: new Date().toISOString()
    };

    try {
        localStorage.setItem(deliveryLocationStorageKey, JSON.stringify(savedLocation));
    } catch (error) {
        console.error('Unable to save the delivery address.', error);
        showToast('We could not save this address. Please check your browser storage and try again.');
        return;
    }

    document.getElementById('deliveryAddressDetails').value = '';
    mapLinkInput.value = '';
    showDeliveryHome();
    if (returnToCheckoutAfterAddressEdit) {
        resumeCheckoutAfterAddressEdit();
    } else {
        rememberLastScreen('newHome');
    }
}

function resumeCheckoutAfterAddressEdit() {
    returnToCheckoutAfterAddressEdit = false;
    const checkoutScreen = document.getElementById('checkoutActionScreen');
    const addressText = checkoutScreen.querySelector('.address-text');
    if (addressText) {
        addressText.textContent = document.getElementById('selectedAddressText').textContent;
    }
    checkoutScreen.classList.add('active');
    rememberLastScreen('cart');
}

function getCurrentAppRole() {
    const hash = (window.location.hash || '').replace('#', '').split('?')[0].trim().toLowerCase();
    return ['user', 'rider', 'admin', 'merchant'].includes(hash) ? hash : 'main';
}

function rememberLastScreen(screen, detail = {}) {
    if (suppressLastScreenWrites) return;
    try {
        localStorage.setItem(`${lastScreenStoragePrefix}${getCurrentAppRole()}`, JSON.stringify({ screen, detail }));
    } catch (error) {
        console.warn('Unable to save the last screen.', error);
    }
}

function restoreLastScreen(role = getCurrentAppRole()) {
    let savedState;
    try {
        savedState = JSON.parse(localStorage.getItem(`${lastScreenStoragePrefix}${role}`) || 'null');
    } catch (error) {
        return false;
    }

    if (!savedState?.screen) return false;
    const detail = savedState.detail || {};

    switch (savedState.screen) {
        case 'home':
            if (getSavedDeliveryLocation()) showDeliveryHome();
            else showDeliveryLanding();
            return true;
        case 'addressPicker':
            if (getSavedDeliveryLocation()) showDeliveryHome();
            else openDeliveryLocationPicker();
            return true;
        case 'map':
            if (getSavedDeliveryLocation()) showDeliveryHome();
            else showDeliveryLanding();
            return true;
        case 'newHome':
            if (getSavedDeliveryLocation()) {
                showDeliveryHome();
            } else {
                showDeliveryLanding();
            }
            return true;
        case 'contentSearch':
            openContentSearch();
            return true;
        case 'category':
            if (!detail.title) return false;
            showDetailScreen(detail.title);
            return true;
        case 'restaurant':
            if (!detail.name) return false;
            openRestaurant(detail.name);
            return true;
        case 'cart':
            openCart();
            return true;
        case 'orders':
            openCustomerOrders();
            return true;
        case 'profile':
            openProfile();
            return true;
        case 'rider':
            if (role !== 'rider') return false;
            return true;
        case 'admin':
            if (role !== 'admin') return false;
            if (detail.section) {
                Array.from(document.querySelectorAll('.admin-nav-item')).find(item => item.dataset.section === detail.section)?.click();
            }
            return true;
        case 'merchant':
            if (role !== 'merchant') return false;
            if (detail.view !== 'dashboard') navigateMerchantView(detail.view || 'dashboard');
            return true;
        default:
            return false;
    }
}

function hideMap(){ const m=ui.get('map'); if(m) m.style.display='none'; }
function showMap(){ const m=ui.get('map'); if(m) m.style.display='block'; }
function updateAddAddressBtn(){
  const btn = document.getElementById('addAddressBtn');
  if(!btn) return;
  const newHome = document.getElementById('newHomeScreen');
  const cat = document.getElementById('categoryScreen');
  if((newHome && newHome.classList.contains('active')) ||
     (cat && cat.classList.contains('active'))){
    btn.style.display='none';
  } else {
    btn.style.display='block';
  }
}

// --- App startup and navigation ---
const loginForm = document.getElementById('loginForm');
const loginStatus = document.getElementById('loginStatus');
const loginWelcome = document.getElementById('loginWelcome');
const loginDescription = document.getElementById('loginDescription');
const loginModeLabel = document.getElementById('loginModeLabel');
const loginPassword = document.getElementById('loginPassword');
const toggleLoginPassword = document.getElementById('toggleLoginPassword');
const signupNameField = document.getElementById('signupNameField');
const signupName = document.getElementById('loginSignupName');
const signupPhoneField = document.getElementById('signupPhoneField');
const signupPhone = document.getElementById('loginSignupPhone');
const signupConfirmField = document.getElementById('signupConfirmField');
const signupConfirmPassword = document.getElementById('loginConfirmPassword');
const loginOptions = document.getElementById('loginOptions');
const loginDivider = document.getElementById('loginDivider');
const loginGoogle = document.getElementById('loginGoogle');
const forgotPasswordBtn = document.getElementById('forgotPasswordBtn');
const loginSubmitLabel = document.getElementById('loginSubmitLabel');
const loginSignupPrompt = document.getElementById('loginSignupPrompt');
const toggleSignupMode = document.getElementById('toggleSignupMode');

function setLoginStatus(message, tone = 'info') {
    if (!loginStatus) return;
    loginStatus.textContent = message;
    loginStatus.dataset.tone = tone;
}
let isSignupMode = false;
let checkoutAfterCustomerLogin = false;
let ordersAfterCustomerLogin = false;
let guestCheckoutMode = false;
let requestedAppRole = getRequestedAppRoleFromHash();

function getRequestedAppRoleFromHash() {
    const role = (window.location.hash || '').replace('#', '').trim().toLowerCase();
    return ['user', 'merchant', 'rider', 'admin'].includes(role) ? role : null;
}

function isStaffRole(role) {
    return ['merchant', 'rider', 'admin'].includes(role);
}

function getAuthenticationErrorMessage(error) {
    if (['auth/invalid-credential', 'auth/wrong-password', 'auth/user-not-found'].includes(error?.code)) {
        return 'Email or password is incorrect. If this account uses Google, choose Continue with Google; otherwise use Forgot password.';
    }
    if (error?.code === 'auth/too-many-requests') {
        return 'Too many sign-in attempts. Wait a little and try again, or use Forgot password.';
    }
    if (error?.code === 'auth/network-request-failed') {
        return 'Could not reach the sign-in service. Check your internet connection and try again.';
    }
    return error?.message || 'Authentication failed. Please try again.';
}

function setSignupMode(enabled) {
    if (enabled && isStaffRole(requestedAppRole)) return;
    isSignupMode = enabled;
    signupNameField.hidden = !enabled;
    signupName.required = enabled;
    signupPhoneField.hidden = !enabled;
    signupConfirmField.hidden = !enabled;
    signupConfirmPassword.required = enabled;
    loginOptions.hidden = enabled;
    const canUseGoogleSignIn = !isStaffRole(requestedAppRole) || requestedAppRole === 'admin';
    loginDivider.hidden = !canUseGoogleSignIn;
    loginGoogle.hidden = !canUseGoogleSignIn;
    loginWelcome.textContent = enabled ? 'Create your account' : 'Sign in to your account';
    loginDescription.textContent = enabled
        ? 'Create an account to place and track your orders.'
        : 'Sign in with your account. Staff accounts open their assigned workspace automatically.';
    loginModeLabel.textContent = enabled ? 'CREATE ACCOUNT' : 'WELCOME BACK';
    loginSubmitLabel.textContent = enabled ? 'Create account' : 'Sign in';
    loginSignupPrompt.textContent = enabled ? 'Already have an account?' : "Don't have an account?";
    toggleSignupMode.textContent = enabled ? 'Sign in' : 'Sign up';
    loginPassword.autocomplete = enabled ? 'new-password' : 'current-password';
    if (enabled) {
        loginPassword.setAttribute('minlength', '8');
    } else {
        loginPassword.removeAttribute('minlength');
    }
    loginPassword.value = '';
    signupPhone.value = '';
    signupConfirmPassword.value = '';
    signupConfirmPassword.setCustomValidity('');
    setLoginStatus('');
    loginPassword.type = 'password';
    signupConfirmPassword.type = 'password';
    toggleLoginPassword.setAttribute('aria-label', 'Show password');
    toggleLoginPassword.setAttribute('aria-pressed', 'false');
    (enabled ? signupName : document.getElementById('loginEmail')).focus();
}

function configureLoginRole(role) {
    requestedAppRole = role;
    if (isStaffRole(role) && isSignupMode) setSignupMode(false);
    const staffLogin = isStaffRole(role);
    const canUseGoogleSignIn = !staffLogin || role === 'admin';
    loginDivider.hidden = !canUseGoogleSignIn;
    loginGoogle.hidden = !canUseGoogleSignIn;
    toggleSignupMode.hidden = staffLogin;
    if (loginSignupPrompt.parentElement) loginSignupPrompt.parentElement.hidden = staffLogin;
    if (staffLogin) {
        const roleName = role === 'merchant' ? 'merchant' : role;
        loginWelcome.textContent = `Sign in to your ${roleName} account`;
        loginDescription.textContent = 'Staff access is created and managed by an app administrator.';
        loginModeLabel.textContent = `${role.toUpperCase()} SIGN-IN`;
        loginSubmitLabel.textContent = 'Sign in';
    } else {
        loginWelcome.textContent = isSignupMode ? 'Create your account' : 'Sign in to your account';
        loginDescription.textContent = isSignupMode
            ? 'Create an account to place and track your orders.'
            : role === null
                ? 'Sign in with your account. Staff accounts open their assigned workspace automatically.'
                : 'Enter your details below to continue.';
        loginModeLabel.textContent = isSignupMode ? 'CREATE ACCOUNT' : 'WELCOME BACK';
    }
}

function showLoginForRole(role, message) {
    configureLoginRole(role);
    document.getElementById('splash')?.style.setProperty('display', 'none');
    document.getElementById('loginScreen')?.classList.add('is-visible');
    setLoginStatus(message, 'warning');
}

function launchAuthenticatedWorkspace(role) {
    document.body.dataset.appRole = role;
    window.dispatchEvent(new Event('ingofood:auth-state-changed'));
    if (window.parent && window.parent !== window) {
        window.parent.dispatchEvent(new Event('ingofood:auth-state-changed'));
    }
    document.getElementById('splash')?.style.setProperty('display', 'none');
    document.getElementById('loginScreen')?.classList.remove('is-visible');
    const home = document.getElementById('home');
    if (home) home.style.display = role === 'user' ? 'block' : 'none';

    if (role === 'user') {
        if (!restoreLastScreen('user')) {
            if (getSavedDeliveryLocation()) {
                showDeliveryHome();
                rememberLastScreen('newHome');
            } else {
                openDeliveryLocationPicker();
                rememberLastScreen('addressPicker');
            }
        }
        return;
    }

    const roleScreens = {
        rider: openRider,
        admin: openAdmin,
        merchant: openShopPortal
    };
    roleScreens[role]();
    if (!restoreLastScreen(role)) rememberLastScreen(role);
}

async function finishAuthentication(user) {
    const { bootstrapFirstAdmin, getCurrentAppRole, sendCurrentUserEmailVerification } = await import('./modules/customer-auth.js');
    if (user.email?.toLocaleLowerCase() === 'sadikkirya@gmail.com') {
        if (!user.emailVerified) {
            setLoginStatus('Sending administrator email verification…', 'processing');
            await sendCurrentUserEmailVerification(user);
            showLoginForRole(null, 'Verification email sent. Verify the owner email, then sign in again to open the administrator workspace.');
            return false;
        }
        setLoginStatus('Verifying first administrator access…', 'processing');
        await bootstrapFirstAdmin();
    }
    const role = await getCurrentAppRole(user);
    if (requestedAppRole && role !== requestedAppRole) {
        showLoginForRole(
            requestedAppRole,
            `This account has ${role} access. Sign in with an account authorized for ${requestedAppRole}.`
        );
        return false;
    }

    if (role === 'user') await loadAndRenderCustomerProfile(user);
    configureLoginRole(role);
    launchAuthenticatedWorkspace(role);
    if (checkoutAfterCustomerLogin) {
        checkoutAfterCustomerLogin = false;
        document.querySelector('.checkout-btn')?.click();
    } else if (ordersAfterCustomerLogin) {
        ordersAfterCustomerLogin = false;
        openCustomerOrders();
    }
    return true;
}

async function requestRoleWorkspace(role) {
    const finishActivity = beginAppActivity('Checking access to your workspace…');
    try {
        const { getCurrentAppRole, getCurrentCustomer } = await import('./modules/customer-auth.js');
        const user = await getCurrentCustomer();
        if (!user) {
            showLoginForRole(role, `Sign in to continue to the ${role} app.`);
            return;
        }
        const currentRole = await getCurrentAppRole(user);
        if (currentRole !== role) {
            showToast(`This account does not have ${role} access.`);
            return;
        }
        configureLoginRole(role);
        launchAuthenticatedWorkspace(role);
    } catch (error) {
        console.error('Unable to verify access to the requested app.', error);
        showToast(error.message || 'Access could not be verified. Please try again.');
    } finally {
        finishActivity();
    }
}

toggleLoginPassword?.addEventListener('click', () => {
    const showPassword = loginPassword.type === 'password';
    loginPassword.type = showPassword ? 'text' : 'password';
    toggleLoginPassword.setAttribute('aria-label', showPassword ? 'Hide password' : 'Show password');
    toggleLoginPassword.setAttribute('aria-pressed', String(showPassword));
});

loginForm?.addEventListener('submit', async event => {
    event.preventDefault();
    if (isSignupMode) {
        if (loginPassword.value !== signupConfirmPassword.value) {
            const message = 'Passwords do not match.';
            signupConfirmPassword.setCustomValidity(message);
            signupConfirmPassword.reportValidity();
            setLoginStatus(message, 'error');
            return;
        }
    }

    const submitButton = loginForm.querySelector('.login-submit');
    submitButton.disabled = true;
    setLoginStatus(isSignupMode ? 'Creating your account…' : 'Signing in…', 'processing');
    loginSubmitLabel.textContent = isSignupMode ? 'Creating account…' : 'Signing in…';
    submitButton.classList.add('is-loading');
    const finishActivity = beginAppActivity(isSignupMode ? 'Creating your account…' : 'Signing in…');
    try {
        const {
            createCustomerAccount,
            saveCustomerProfile,
            signInCustomerWithEmail
        } = await import('./modules/customer-auth.js');
        let user;
        if (isSignupMode) {
            const displayName = signupName.value.trim();
            const phoneNumber = signupPhone.value.trim();
            user = await createCustomerAccount(
                loginEmail.value.trim(),
                loginPassword.value,
                displayName,
                document.getElementById('loginRemember').checked
            );
            try {
                await saveCustomerProfile({ displayName, phoneNumber });
            } catch (error) {
                console.error('Unable to save the customer profile.', error);
                showToast('Account created, but profile details could not be saved.');
            }
            if (!user) throw new Error('Firebase did not return the new customer account.');
        } else {
            user = await signInCustomerWithEmail(
                loginEmail.value.trim(),
                loginPassword.value,
                document.getElementById('loginRemember').checked
            );
        }
        setLoginStatus(isSignupMode ? 'Account created successfully.' : 'Signed in successfully.', 'success');
        await finishAuthentication(user);
        if (orderId) {
            sessionStorage.setItem('ingofoodNotificationOrderId', orderId);
            if (role === 'user' && ordersRequested) {
                await openCustomerOrders();
                highlightNotificationOrder(orderId);
            } else if (role === 'admin') {
                await refreshAdminLiveOperations();
                await openAdminOrderDetail(orderId);
            } else if (role === 'merchant') {
                openMerchantActiveOrders();
                highlightNotificationOrder(orderId);
            } else if (role === 'rider') {
                openRider();
                highlightNotificationOrder(orderId);
            }
        }
    } catch (error) {
        console.error('Unable to authenticate the customer.', error);
        setLoginStatus(getAuthenticationErrorMessage(error), 'error');
    } finally {
        submitButton.disabled = false;
        submitButton.classList.remove('is-loading');
        loginSubmitLabel.textContent = isSignupMode ? 'Create account' : 'Sign in';
        finishActivity();
    }
});

loginGoogle?.addEventListener('click', async () => {
    loginGoogle.disabled = true;
    setLoginStatus('Connecting to Google…', 'processing');
    loginGoogle.classList.add('is-loading');
    const finishActivity = beginAppActivity('Connecting to Google…');
    try {
        if (['merchant', 'rider'].includes(requestedAppRole)) {
            throw new Error('Merchant and rider access is granted only to accounts created by an app administrator.');
        }
        const { signInCustomerWithGoogle } = await import('./modules/customer-auth.js');
        const user = await signInCustomerWithGoogle(document.getElementById('loginRemember').checked);
        setLoginStatus('Signed in successfully.', 'success');
        await finishAuthentication(user);
    } catch (error) {
        console.error('Unable to sign in with Google.', error);
        setLoginStatus(getAuthenticationErrorMessage(error), 'error');
    } finally {
        loginGoogle.disabled = false;
        loginGoogle.classList.remove('is-loading');
        finishActivity();
    }
});

forgotPasswordBtn?.addEventListener('click', async () => {
    const email = loginEmail.value.trim();
    if (!email) {
        setLoginStatus('Enter your email address first, then choose Forgot password.', 'warning');
        loginEmail.focus();
        return;
    }
    forgotPasswordBtn.disabled = true;
    const forgotOriginalText = forgotPasswordBtn.textContent;
    forgotPasswordBtn.textContent = 'Sending…';
    setLoginStatus('Sending password reset email…', 'processing');
    const finishActivity = beginAppActivity('Sending your password reset email…');
    try {
        const { sendCustomerPasswordReset } = await import('./modules/customer-auth.js');
        await sendCustomerPasswordReset(email);
        setLoginStatus('If an account exists for that email, a password reset link has been sent.', 'success');
    } catch (error) {
        console.error('Unable to send a password reset email.', error);
        setLoginStatus(error.message || 'Password reset could not be sent. Please try again.', 'error');
    } finally {
        forgotPasswordBtn.disabled = false;
        forgotPasswordBtn.textContent = forgotOriginalText;
        finishActivity();
    }
});

signupConfirmPassword?.addEventListener('input', () => signupConfirmPassword.setCustomValidity(''));
loginPassword?.addEventListener('input', () => signupConfirmPassword.setCustomValidity(''));
toggleSignupMode?.addEventListener('click', () => setSignupMode(!isSignupMode));

function openRoleScreenFromHash() {
    const hash = (window.location.hash || '').replace('#', '').trim().toLowerCase();
    const [route, query = ''] = hash.split('?');
    const orderId = new URLSearchParams(query).get('order') || '';
    const ordersRequested = route === 'orders';
    const role = requestedAppRole || (ordersRequested ? 'user' : ['user', 'rider', 'admin', 'merchant'].includes(route) ? route : null);
    if (!role) return false;
    if (ordersRequested) {
        requestedAppRole = 'user';
        ordersAfterCustomerLogin = true;
    }
    configureLoginRole(role);

    void (async () => {
        try {
            const { getCurrentCustomer } = await import('./modules/customer-auth.js');
            const user = await getCurrentCustomer();
            if (!user) {
                if (ordersRequested) {
                    launchAuthenticatedWorkspace('user');
                    openCustomerOrders();
                } else if (role === 'user') launchAuthenticatedWorkspace('user');
                else showLoginForRole(role, `Sign in to continue to the ${role} app.`);
                return;
            }
            await finishAuthentication(user);
        } catch (error) {
            console.error('Unable to verify the signed-in app role.', error);
            showLoginForRole(role, error.message || 'Sign-in could not be verified. Please try again.');
        }
    })();
    return true;
}

/* Splash */
document.addEventListener('DOMContentLoaded', () => {
    if (openRoleScreenFromHash()) return;

    void (async () => {
        try {
            const { getCurrentCustomer } = await import('./modules/customer-auth.js');
            const user = await getCurrentCustomer();
            if (user) {
                await finishAuthentication(user);
                return;
            }
            launchAuthenticatedWorkspace('user');
        } catch (error) {
            console.error('Unable to restore the signed-in session.', error);
            showLoginForRole(null, error.message || 'Sign-in is temporarily unavailable.');
        }
    })();
});

document.getElementById('homeSearchBtn')?.addEventListener('click', openContentSearch);

/* Open Map */
document.getElementById('openMapBtn')?.addEventListener('click',()=>{
  document.getElementById('home').style.display='none';
  document.getElementById('mapScreen').style.display='block';
    rememberLastScreen('map');
  setTimeout(()=> document.getElementById('bottomCard').classList.add('show'),200);

  if(!map){
    map=L.map('map').setView([24.4539,54.3773],13);
    const deliveryPinIcon = L.divIcon({
        html: '📍',
        className: 'delivery-pin-icon',
        iconSize: [30, 30],
        iconAnchor: [15, 30]
    });
    // Open, no-key map layers for a professional delivery app.
        const streetTiles = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
            attribution: '&copy; OpenStreetMap contributors &copy; Esri',
            maxZoom: 19
    });
    const cycleTiles = L.tileLayer('https://{s}.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors &copy; CyclOSM',
      subdomains: 'abc',
      maxZoom: 20
    });
    const satelliteTiles = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      attribution: 'Tiles &copy; Esri',
      maxZoom: 19
    });
    const baseLayers = {
      'Street Map': streetTiles,
      'Cycle Map': cycleTiles,
      'Satellite': satelliteTiles
    };
    L.control.layers(baseLayers, null, { position: 'bottomright' }).addTo(map);
    streetTiles.addTo(map);
    marker=L.marker([24.4539,54.3773],{draggable:true, icon: deliveryPinIcon}).addTo(map);
    marker.on('dragend', ()=>{
      reverseGeocode(marker.getLatLng());
      showSearchCard();
    });
    map.on('click', (e) => {
      marker.setLatLng(e.latlng);
      reverseGeocode(e.latlng);
      showSearchCard();
    });
  }
  setTimeout(()=>map.invalidateSize(),300);
});

document.getElementById('openDeliveryLocationBtn').addEventListener('click', openDeliveryLocationPicker);
document.getElementById('deliveryLocationBackBtn').addEventListener('click', () => {
    if (deliveryLocationStep === 0) {
        closeDeliveryLocationPicker();
        return;
    }
    deliveryLocationStep -= 1;
    const key = deliveryLocationSteps[deliveryLocationStep].key;
    delete pendingDeliveryLocation[key];
    deliveryLocationSteps.slice(deliveryLocationStep + 1).forEach(step => {
        delete pendingDeliveryLocation[step.key];
    });
    document.getElementById('deliveryLocationSearch').value = '';
    renderDeliveryLocationPicker();
    animateDeliveryLocationStepChange('backward');
});
document.getElementById('deliveryLocationSearch').addEventListener('input', renderDeliveryLocationPicker);
document.getElementById('confirmDeliveryLocationBtn').addEventListener('click', saveDeliveryLocation);
document.getElementById('selectedAddressCard').addEventListener('click', openDeliveryLocationPicker);

/* Reverse geocoding */
function reverseGeocode(latlng){
  // Reverse geocoding with English language preference and structured address
  fetch(`https://nominatim.openstreetmap.org/reverse?lat=${latlng.lat}&lon=${latlng.lng}&format=json&accept-language=en&language=en`)
    .then(res=>res.json())
    .then(data=>{
      if(data && data.display_name){
        // Extract clean English address without Arabic characters
        let address = data.display_name;
        // Ensure we're using the English version
        if(data.address){
          // Build address from components for better English formatting
          const addr_parts = [];
          if(data.address.road) addr_parts.push(data.address.road);
          if(data.address.village) addr_parts.push(data.address.village);
          if(data.address.city) addr_parts.push(data.address.city);
          if(data.address.state) addr_parts.push(data.address.state);
          if(data.address.country) addr_parts.push(data.address.country);
          if(addr_parts.length > 0) address = addr_parts.join(', ');
        }
        document.getElementById('selectedAddress').textContent = address;
        updateSelectedAddressCard();
      }
    });
}

function updateSelectedAddressCard(){
  const addrText = document.getElementById('selectedAddress')?.textContent || '';
  const fullAddress = addrText && addrText !== 'Select a location on the map'
    ? addrText
    : 'Set delivery address';
  document.getElementById('selectedAddressText').textContent = fullAddress;
  const savedLocation = getSavedDeliveryLocation();
  const shortAddress = (savedLocation?.fullAddress === fullAddress ? savedLocation.shortAddress : '') ||
    (fullAddress !== 'Set delivery address'
      ? fullAddress.split(',').map(part => part.trim()).filter(part =>
          part && !/^uganda$/i.test(part)
        ).slice(0, 2).join(', ')
      : '');
  document.getElementById('homeAddressText').textContent = shortAddress || fullAddress;

  updateAddressSummary();
}

let customerNavigationOrigin = 'home';

function returnToDiscover() {
    const screen = document.getElementById('contentSearchScreen');
    if (screen) screen.classList.add('active');
    setCustomerBottomNavActive('discover');
    rememberLastScreen('contentSearch');
}

function closeRestaurantAndReturn() {
    const restaurantScreen = document.getElementById('restaurantScreen');
    const categoryScreen = document.getElementById('categoryScreen');
    if (restaurantScreen) restaurantScreen.classList.remove('active');
    if (customerNavigationOrigin === 'discover') {
        customerNavigationOrigin = 'home';
        returnToDiscover();
        return;
    }
    if (customerNavigationOrigin === 'category-discover') {
        if (!categoryScreen?.classList.contains('active')) {
            customerNavigationOrigin = 'home';
            returnToDiscover();
            return;
        }
        customerNavigationOrigin = 'discover-category';
        rememberLastScreen('category', { title: catTitle.textContent });
        return;
    }
    if (customerNavigationOrigin === 'category-home') {
        if (!categoryScreen?.classList.contains('active')) {
            customerNavigationOrigin = 'home';
            rememberLastScreen('newHome');
            updateAddAddressBtn();
            return;
        }
        customerNavigationOrigin = 'home';
        rememberLastScreen('category', { title: catTitle.textContent });
        return;
    }
    rememberLastScreen('category', { title: catTitle.textContent });
}

// Consolidated back navigation logic
function navigateBack() {
    const homeScreen = document.getElementById('home');
    const mapScreen = document.getElementById('mapScreen');
    const newHomeScreen = document.getElementById('newHomeScreen');
    const categoryScreen = document.getElementById('categoryScreen');
    const restaurantScreen = document.getElementById('restaurantScreen');
    const contentSearchScreen = document.getElementById('contentSearchScreen');
    const searchCard = document.getElementById('searchCard');

    // From Content Search, go back to New Home Screen only when no top screen is open
    if (contentSearchScreen && contentSearchScreen.classList.contains('active') &&
        !restaurantScreen.classList.contains('active') &&
        !categoryScreen.classList.contains('active')) {
        contentSearchScreen.classList.remove('active');
        rememberLastScreen('newHome');
        return;
    }

    // From Restaurant screen, return to its exact previous context
    if (restaurantScreen.classList.contains('active')) {
        closeRestaurantAndReturn();
        return;
    }

    // From Category screen, return to Discover or Home
    if (categoryScreen.classList.contains('active')) {
        categoryScreen.classList.remove('active');
        if (customerNavigationOrigin === 'discover-category') {
            customerNavigationOrigin = 'home';
            returnToDiscover();
            return;
        }
        rememberLastScreen('newHome');
        updateAddAddressBtn();
        return;
    }

    // From New Home screen, go back to Map screen
    if (newHomeScreen.classList.contains('active')) {
        // Wait for the screen transition to fully complete before redrawing the map.
        // This is more reliable than a fixed setTimeout.
        newHomeScreen.addEventListener('transitionend', function onTransitionEnd(e) {
            // Ensure we only act when the main 'bottom' transition is complete
            if (e.target === newHomeScreen && e.propertyName === 'bottom' && map) {
                map.invalidateSize();
            }
        }, { once: true }); // The listener will automatically remove itself after firing once.

        newHomeScreen.classList.remove('active');
        mapScreen.style.display = 'block';
        showMap();
        homeScreen.style.display = 'none';
        document.getElementById('bottomCard').classList.add('show');
        searchCard.classList.remove('show');
        searchCard.classList.remove('expanded');
        updateAddAddressBtn();
        document.getElementById('backBtn').style.opacity = '1';
        document.getElementById('currentLocationBtn').style.opacity = '1';
        const zoomControl = document.querySelector('.leaflet-control-zoom');
        if (zoomControl) zoomControl.style.opacity = '1';
        rememberLastScreen('map');
        return;
    }

    // From Map screen, go back to Home screen
    if (mapScreen.style.display === 'block') {
        mapScreen.style.display = 'none';
        homeScreen.style.display = 'block';
        document.getElementById('bottomCard').classList.remove('show');
        searchCard.classList.remove('show');
        searchCard.classList.remove('expanded');
        rememberLastScreen('home');
        return;
    }
}

/* Show search card */
function showSearchCard(){
  document.getElementById('searchNormalContent').style.display = 'flex';
  document.getElementById('searchErrorContent').classList.remove('active');
  const searchCard = document.getElementById('searchCard');
  const bottomCard = document.getElementById('bottomCard');
  searchCard.classList.add('show');
  bottomCard.classList.remove('show');
  updateAddAddressBtn();
}

function closeSearchUI() {
    const searchCard = document.getElementById('searchCard');
    const bottomCard = document.getElementById('bottomCard');

    if (!searchCard.classList.contains('show')) return;

    const handleTransitionEnd = (e) => {
        // Ensure we only act when the main 'bottom' transition is complete
        if (e.target === searchCard && e.propertyName === 'bottom') {
            if (map) map.invalidateSize();
            bottomCard.classList.add('show');
            updateAddAddressBtn();
            searchCard.removeEventListener('transitionend', handleTransitionEnd);
        }
    };
    searchCard.addEventListener('transitionend', handleTransitionEnd);

    showMap(); // Show map immediately behind the closing card
    searchCard.classList.remove('expanded');
    searchCard.classList.remove('show');

    document.getElementById('backBtn').style.opacity = '1';
    document.getElementById('currentLocationBtn').style.opacity = '1';
    const zoomControl = document.querySelector('.leaflet-control-zoom');
    if (zoomControl) zoomControl.style.opacity = '1';
}

/* Expand search card when input focused */
const searchInput = document.getElementById('searchInput');
searchInput.addEventListener('focus',()=>{
  const searchCard = document.getElementById('searchCard');
  searchCard.classList.add('expanded');
  document.getElementById('backBtn').style.opacity='0';
  document.getElementById('currentLocationBtn').style.opacity='0';
  const zoomControl = document.querySelector('.leaflet-control-zoom');
  if (zoomControl) zoomControl.style.opacity='0';
});

/* Collapse search card */
document.getElementById('closeSearch').addEventListener('click', closeSearchUI);

/* Current Location */
document.getElementById('currentLocationBtn').addEventListener('click',()=>{
  const locationBtn = document.getElementById('currentLocationBtn');
  locationBtn.classList.add('locating');

  if(navigator.geolocation){
    navigator.geolocation.getCurrentPosition(pos=>{
      const lat=pos.coords.latitude, lng=pos.coords.longitude;
      marker.setLatLng([lat,lng]);
      reverseGeocode({lat,lng});
      map.setView([lat,lng],15);
      locationBtn.classList.remove('locating');
    },()=>{
      locationBtn.classList.remove('locating');
      void popupAlert('Location unavailable', 'Unable to access your location.', 'warning');
    });
  } else {
    locationBtn.classList.remove('locating');
    void popupAlert('Location unavailable', 'Geolocation is not supported by this browser.', 'warning');
  }
});

/* Back button */
document.getElementById('backBtn').addEventListener('click', navigateBack);

/* Show address on newHomeScreen when returning from map */
document.getElementById('addAddressBtn').addEventListener('click',()=>{
  const newScreen = document.getElementById('newHomeScreen');
  newScreen.classList.add('active');
    rememberLastScreen('newHome');
  updateSelectedAddressCard();
  hideMap();
  updateAddAddressBtn();
});

/* Click on header to go to map if no address selected */
/* This is now handled by the click on selectedAddressCard itself. */

/* Autocomplete */
const suggList = document.getElementById('autocompleteSuggestions');
searchInput.addEventListener('input',()=>{
  const value = searchInput.value.trim();
  if(!value){ suggList.innerHTML=''; return; }

  fetch(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(value)}&format=json&addressdetails=1&limit=5&accept-language=en&language=en`)
    .then(res=>res.json())
    .then(data=>{
      suggList.innerHTML='';
      data.forEach(place=>{
        const li=document.createElement('li');
        li.textContent=place.display_name;
        li.addEventListener('click',()=>{
          searchInput.value=place.display_name;
          suggList.innerHTML='';
          const lat=parseFloat(place.lat), lng=parseFloat(place.lon);
          marker.setLatLng([lat,lng]);
          map.setView([lat,lng],15);
          document.getElementById('selectedAddress').textContent = place.display_name;
          document.getElementById('selectedAddressText').textContent = place.display_name;
          updateSelectedAddressCard();
          closeSearchUI();
        });
        suggList.appendChild(li);
      });
    });
});

// Draggable grid items inside newHomeScreen
const newHomeScreen = document.getElementById('newHomeScreen');

newHomeScreen.addEventListener('dragover', (event) => {
  event.preventDefault();
});

newHomeScreen.addEventListener('drop', (event) => {
  event.preventDefault();
  const tileId = event.dataTransfer.getData('text/plain');
  const tile = document.getElementById(tileId);
  if (tile) {
    tile.classList.remove('dragging');
    tile.style.transform = '';
  }
});

function bindHomeCategoryTileDrag(tile, index) {
  tile.setAttribute('draggable','true');
  tile.setAttribute('id', `grid-item-${index}`);
  const initial = {x:0,y:0};

  tile.addEventListener('dragstart', (event)=>{
    tile.classList.add('dragging');
    initial.x = tile.offsetLeft;
    initial.y = tile.offsetTop;
    event.dataTransfer.setData('text/plain', tile.id);
    event.dataTransfer.effectAllowed = 'move';
  });

  tile.addEventListener('dragend', ()=>{
    tile.classList.remove('dragging');
    tile.style.transform = `translate(0, 0)`;
  });
}

function openContentSearch() {
    const screen = document.getElementById('contentSearchScreen');
    screen.classList.add('active');
    setCustomerBottomNavActive('discover');
    rememberLastScreen('contentSearch');
    customerNavigationOrigin = 'home';
    currentSearchQuery = '';
    activeSearchTab = 'all';
    const searchInput = document.getElementById('contentSearchInput');
    if (searchInput) searchInput.value = '';
    const browse = document.getElementById('searchBrowseContent');
    const results = document.getElementById('searchResultsContainer');
    if (browse) browse.hidden = false;
    if (results) {
        results.hidden = true;
        results.replaceChildren();
    }
    
    renderCustomerCategoryGrid(document.getElementById('searchCategoriesGrid'));
    populateSearchPopularShops();
    populateSearchAllItems();
}

function populateSearchPopularShops() {
    const container = document.getElementById('searchShopsScroll');
    if (!container) return;
    container.replaceChildren();

    const businessCategories = customerCategories.filter(category => category.kind === 'business');
    const vendorMap = new Map();
    businessCategories.forEach(category => {
        getCustomerVendorListings(category.name).forEach(vendor => {
            const key = vendor.id || vendor.name;
            if (!vendorMap.has(key)) vendorMap.set(key, vendor);
        });
    });
    const vendors = [...vendorMap.values()];
    if (!vendors.length) {
        const emptyState = document.createElement('p');
        emptyState.className = 'vendor-location-empty';
        emptyState.textContent = getSavedDeliveryLocation()
            ? 'No restaurants are available yet. Businesses will appear here after the admin adds them.'
            : 'Choose a delivery address to see restaurants serving your area.';
        container.appendChild(emptyState);
        return;
    }
    const shops = vendors.slice(0, 6).map(vendor => ({
        name: vendor.name,
        subtitle: vendor.orderingOpen
            ? `${vendor.category || 'Shop'} · Accepting orders`
            : vendor.orderingEnabled ? `${vendor.category || 'Shop'} · Closed` : `${vendor.category || 'Shop'} · Coming soon`,
        image: getVendorCardPhoto(vendor),
        open: () => {
            customerNavigationOrigin = 'discover';
            openRestaurant(vendor.name, getCustomerVendorMenu(vendor), vendor);
        }
    }));

    shops.forEach(shop => {
        const card = document.createElement('button');
        card.className = 'search-shop-card';
        card.type = 'button';
        card.addEventListener('click', shop.open);

        const image = document.createElement('img');
        image.className = 'search-shop-image';
        image.src = shop.image || '';
        image.alt = '';
        image.loading = 'lazy';

        const details = document.createElement('span');
        details.className = 'search-shop-details';
        const name = document.createElement('strong');
        name.className = 'search-shop-name';
        name.textContent = shop.name;
        const subtitle = document.createElement('span');
        subtitle.className = 'search-shop-subtitle';
        subtitle.textContent = shop.subtitle;
        details.append(name, subtitle);

        const arrow = document.createElement('span');
        arrow.className = 'search-shop-arrow';
        arrow.setAttribute('aria-hidden', 'true');
        arrow.textContent = '›';
        card.append(image, details, arrow);
        container.appendChild(card);
    });
}

function populateSearchAllItems() {
    const container = document.getElementById('searchAllItemsContainer');
    if (!container) return;
    container.replaceChildren();
    const location = getSavedDeliveryLocation();
    const businessCategories = customerCategories.filter(category => category.kind === 'business');
    const vendorMap = new Map();
    businessCategories.forEach(category => {
        getCustomerVendorListings(category.name).forEach(vendor => {
            const key = vendor.id || vendor.name;
            if (!vendorMap.has(key)) vendorMap.set(key, vendor);
        });
    });
    const products = [...vendorMap.values()].flatMap(vendor =>
        vendor.products.map(product => ({ vendor, product }))
    );
    if (!products.length) {
        const emptyState = document.createElement('p');
        emptyState.className = 'vendor-location-empty';
        emptyState.textContent = location
            ? 'No catalog items are currently listed for this delivery area.'
            : 'Choose a delivery address to browse the live catalog.';
        container.appendChild(emptyState);
        return;
    }

    const productMap = new Map();
    products.forEach(({ vendor, product }) => {
        const key = `${vendor.id || vendor.name}:${product.id || product.name}`;
        if (!productMap.has(key)) productMap.set(key, { vendor, product });
    });
    const grouped = new Map();
    [...productMap.values()].forEach(({ vendor, product }) => {
        const categoryName = String(product.category || product.categoryId || 'Other').trim() || 'Other';
        if (!grouped.has(categoryName)) grouped.set(categoryName, []);
        grouped.get(categoryName).push({ vendor, product });
    });
    let itemIndex = 0;
    grouped.forEach((items, categoryName) => {
        const section = document.createElement('div');
        section.className = 'search-category-section search-card-grid-section';
        const heading = document.createElement('h4');
        heading.className = 'search-cat-title';
        heading.textContent = categoryName;
        const scroll = document.createElement('div');
        scroll.className = 'search-item-scroll';
        items.forEach(({ vendor, product }) => {
            scroll.appendChild(createSearchProductCard(vendor, product, itemIndex++));
        });
        section.append(heading, scroll);
        container.appendChild(section);
    });
}

function createSearchProductCard(vendor, product, index = 0) {
    const card = document.createElement('article');
    card.className = 'search-item-card';
    card.style.setProperty('--search-card-index', index % 8);
    const imageWrap = document.createElement('div');
    imageWrap.className = 'search-item-img';
    const imageSource = getProductPhotoSource(product.image);
    if (imageSource) {
        const image = document.createElement('img');
        image.src = imageSource;
        image.alt = product.name || '';
        image.loading = 'lazy';
        imageWrap.appendChild(image);
    } else {
        imageWrap.textContent = product.image || '🍽️';
    }
    const details = document.createElement('div');
    details.className = 'search-item-details';
    const name = document.createElement('div');
    name.className = 'search-item-name';
    name.textContent = product.name;
    const restaurant = document.createElement('div');
    restaurant.className = 'search-item-res';
    restaurant.textContent = vendor.name;
    const row = document.createElement('div');
    row.className = 'search-item-row';
    const price = document.createElement('div');
    price.className = 'search-item-price';
    price.textContent = `USh ${Number(product.price).toLocaleString('en-UG')}`;
    const addButton = document.createElement('button');
    addButton.className = 'search-add-btn';
    addButton.type = 'button';
    addButton.disabled = !vendor.orderingOpen;
    addButton.setAttribute('aria-label', addButton.disabled ? `${product.name} is not available to order yet` : `Add ${product.name} to cart`);
    addButton.textContent = addButton.disabled ? 'Soon' : '+';
    addButton.addEventListener('click', event => {
        event.stopPropagation();
        if (addButton.disabled) return;
        cart.push({
            title: product.name,
            basePrice: product.price,
            quantity: 1,
            addons: [],
            image: product.image || '🍽️',
            productId: product.id,
            merchantId: vendor.id
        });
        trackConversionEvent('cart_add', { merchantId: vendor.id || '', productId: product.id || '' });
        showToast(`${product.name} added!`);
        updateCartView();
    });
    row.append(price, addButton);
    details.append(name, restaurant, row);
    card.append(imageWrap, details);
    card.addEventListener('click', () => {
        customerNavigationOrigin = 'discover';
        openRestaurant(vendor.name, getCustomerVendorMenu(vendor), vendor);
    });
    return card;
}

let activeSearchTab = 'all';
let currentSearchQuery = '';

function getSearchVendors() {
    const vendorMap = new Map();
    customerCategories.filter(category => category.kind === 'business').forEach(category => {
        getCustomerVendorListings(category.name).forEach(vendor => {
            const key = vendor.id || vendor.name;
            if (!vendorMap.has(key)) vendorMap.set(key, vendor);
        });
    });
    return [...vendorMap.values()];
}

function normalizeSearchText(value) {
    return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase();
}

function matchesSearch(value, query) {
    const haystack = normalizeSearchText(value);
    return normalizeSearchText(query).split(/\s+/).filter(Boolean).every(term => haystack.includes(term));
}

function renderSearchResults() {
    const container = document.getElementById('searchResultsContainer');
    if (!container) return;
    const query = currentSearchQuery.trim();
    const vendors = getSearchVendors();
    const categories = customerCategories.filter(category => matchesSearch(`${category.name} ${category.kind}`, query));
    const shops = vendors.filter(vendor =>
        matchesSearch(`${vendor.name} ${vendor.category} ${vendor.town || ''}`, query)
    );
    const products = [];
    const seenProducts = new Set();
    vendors.forEach(vendor => vendor.products.forEach(product => {
        const key = `${vendor.id || vendor.name}:${product.id || product.name}`;
        if (seenProducts.has(key)) return;
        seenProducts.add(key);
        if (matchesSearch(`${product.name} ${product.category || ''} ${vendor.name} ${vendor.category || ''}`, query)) {
            products.push({ vendor, product });
        }
    }));
    container.replaceChildren();
    const count = categories.length + shops.length + products.length;
    const summary = document.createElement('div');
    summary.className = 'search-results-summary';
    const title = document.createElement('h3');
    title.textContent = `Results for “${query}”`;
    const countText = document.createElement('span');
    countText.textContent = `${count} result${count === 1 ? '' : 's'}`;
    summary.append(title, countText);
    container.appendChild(summary);
    const tabs = document.createElement('div');
    tabs.className = 'search-result-tabs';
    [
        ['all', 'All'],
        ['categories', 'Categories'],
        ['shops', 'Shops'],
        ['products', 'Products']
    ].forEach(([key, label]) => {
        const tab = document.createElement('button');
        tab.type = 'button';
        tab.className = `search-result-tab${activeSearchTab === key ? ' is-active' : ''}`;
        tab.textContent = label;
        tab.addEventListener('click', () => {
            activeSearchTab = key;
            renderSearchResults();
        });
        tabs.appendChild(tab);
    });
    container.appendChild(tabs);
    const showCategories = activeSearchTab === 'all' || activeSearchTab === 'categories';
    const showShops = activeSearchTab === 'all' || activeSearchTab === 'shops';
    const showProducts = activeSearchTab === 'all' || activeSearchTab === 'products';
    if (showCategories && categories.length) {
        const section = document.createElement('section');
        section.className = 'search-results-section';
        const heading = document.createElement('h4');
        heading.textContent = 'Categories';
        const grid = document.createElement('div');
        grid.className = 'search-result-categories';
        categories.forEach(category => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'search-result-category';
            button.textContent = category.name;
            button.addEventListener('click', () => {
                customerNavigationOrigin = 'discover-category';
                showDetailScreen(category.name);
            });
            grid.appendChild(button);
        });
        section.append(heading, grid);
        container.appendChild(section);
    }
    if (showShops && shops.length) {
        const section = document.createElement('section');
        section.className = 'search-results-section';
        const heading = document.createElement('h4');
        heading.textContent = 'Shops';
        const grid = document.createElement('div');
        grid.className = 'search-result-shops';
        shops.forEach(vendor => {
            const card = document.createElement('button');
            card.type = 'button';
            card.className = 'search-result-shop';
            const image = document.createElement('img');
            image.src = getVendorCardPhoto(vendor) || '';
            image.alt = '';
            const details = document.createElement('span');
            details.className = 'search-result-shop-details';
            const name = document.createElement('strong');
            name.textContent = vendor.name;
            const meta = document.createElement('span');
            meta.textContent = `${vendor.category || 'Shop'} · ${vendor.orderingOpen ? 'Open' : 'Closed'}`;
            details.append(name, meta);
            card.append(image, details);
            card.addEventListener('click', () => {
                customerNavigationOrigin = 'discover';
                openRestaurant(vendor.name, getCustomerVendorMenu(vendor), vendor);
            });
            grid.appendChild(card);
        });
        section.append(heading, grid);
        container.appendChild(section);
    }
    if (showProducts && products.length) {
        const section = document.createElement('section');
        section.className = 'search-results-section';
        const heading = document.createElement('h4');
        heading.textContent = 'Products';
        const grid = document.createElement('div');
        grid.className = 'search-result-products';
        products.forEach(({ vendor, product }, index) => grid.appendChild(createSearchProductCard(vendor, product, index)));
        section.append(heading, grid);
        container.appendChild(section);
    }
    if (!count || (activeSearchTab === 'categories' && !categories.length) ||
        (activeSearchTab === 'shops' && !shops.length) ||
        (activeSearchTab === 'products' && !products.length)) {
        const empty = document.createElement('p');
        empty.className = 'search-results-empty';
        empty.textContent = `No ${activeSearchTab === 'all' ? '' : activeSearchTab + ' '}results found. Try another name or category.`;
        container.appendChild(empty);
    }
}

const contentSearchInput = document.getElementById('contentSearchInput');
contentSearchInput?.addEventListener('input', event => {
    currentSearchQuery = event.target.value.trim();
    activeSearchTab = 'all';
    const browse = document.getElementById('searchBrowseContent');
    const results = document.getElementById('searchResultsContainer');
    if (!browse || !results) return;
    if (!currentSearchQuery) {
        browse.hidden = false;
        results.hidden = true;
        results.replaceChildren();
        return;
    }
    browse.hidden = true;
    results.hidden = false;
    renderSearchResults();
});

// --- Catalog and discovery screens ---
/* Category Screen Logic */
const categoryScreen = document.getElementById('categoryScreen');
const catTitle = document.getElementById('catTitle');
const catBackBtn = document.getElementById('catBackBtn');

function renderCustomerCategoryGrid(grid) {
    if (!grid) return;
    grid.replaceChildren();
    if (!customerCategoriesLoaded || customerCategoryDirectoryError || !customerCategories.length) {
        const emptyState = document.createElement('p');
        emptyState.className = 'vendor-location-empty';
        emptyState.textContent = customerCategoryDirectoryError
            ? 'Categories could not be loaded. Try again.'
            : customerCategoriesLoaded
                ? 'No categories are currently available.'
                : 'Loading categories…';
        grid.appendChild(emptyState);
        if (customerCategoryDirectoryError) {
            const retryButton = document.createElement('button');
            retryButton.type = 'button';
            retryButton.className = 'mini-btn';
            retryButton.textContent = 'Retry';
            retryButton.addEventListener('click', () => {
                loadCustomerCategories(true).catch(error => {
                    console.error('Unable to reload customer categories.', error);
                });
            });
            grid.appendChild(retryButton);
        }
        return;
    }
    const addTile = (category, index, targetGrid) => {
        const tile = document.createElement('button');
        tile.className = 'grid-item';
        tile.type = 'button';
        const circle = document.createElement('span');
        circle.className = 'circle';
        const imageSource = getProductPhotoSource(category.image);
        if (imageSource) {
            const image = document.createElement('img');
            image.src = imageSource;
            image.alt = '';
            image.setAttribute('aria-hidden', 'true');
            image.className = 'grid-category-icon';
            image.loading = 'lazy';
            circle.appendChild(image);
        }
        const label = document.createElement('span');
        label.className = 'grid-label';
        label.textContent = category.name;
        tile.append(circle, label);
        tile.addEventListener('click', () => {
            customerNavigationOrigin = targetGrid.id === 'searchCategoriesGrid'
                ? 'discover-category'
                : 'home';
            showDetailScreen(category.name);
        });
        if (targetGrid.id === 'homeCategoriesGrid') bindHomeCategoryTileDrag(tile, index);
        targetGrid.appendChild(tile);
    };
    if (grid.id === 'searchCategoriesGrid') {
        const business = customerCategories.filter(category => category.kind === 'business');
        const cuisine = customerCategories.filter(category => category.kind === 'cuisine');
        const special = customerCategories.filter(category => category.kind === 'special');
        const createGroup = (title, categories, initialCount = Infinity) => {
            const group = document.createElement('section');
            group.className = 'search-category-group';
            const heading = document.createElement('h3');
            heading.textContent = title;
            const innerGrid = document.createElement('div');
            innerGrid.className = 'top-grid';
            categories.forEach((category, index) => {
                if (index >= initialCount) return;
                addTile(category, index, innerGrid);
            });
            group.append(heading, innerGrid);
            if (categories.length > initialCount) {
                const seeAll = document.createElement('button');
                seeAll.type = 'button';
                seeAll.className = 'search-see-all';
                seeAll.textContent = `See all ${categories.length} categories`;
                seeAll.addEventListener('click', () => {
                    const expanded = seeAll.classList.toggle('is-expanded');
                    innerGrid.replaceChildren();
                    categories.forEach((category, index) => {
                        if (!expanded && index >= initialCount) return;
                        addTile(category, index, innerGrid);
                    });
                    seeAll.textContent = expanded ? 'Show fewer categories' : `See all ${categories.length} categories`;
                });
                group.appendChild(seeAll);
            }
            grid.appendChild(group);
        };
        createGroup('Shop Types', business);
        createGroup('Food & Cuisine', cuisine, 10);
        createGroup('Quick Discovery', special);
        return;
    }
    const categoriesToRender = grid.id === 'homeCategoriesGrid'
        ? customerCategories.filter(category => (category.kind || 'cuisine') === 'business')
        : customerCategories;
    categoriesToRender.forEach((category, index) => addTile(category, index, grid));
}

function populateUnifiedCategoryDropdowns(currentValue = '') {
    const options = customerCategories.filter(category => category.kind === 'cuisine');
    if (!options.length) options.push({ id: 'other', name: 'Other' });
    ['adminProductCategory', 'editItemCategory'].forEach(id => {
        const select = document.getElementById(id);
        if (!(select instanceof HTMLSelectElement)) return;
        select.replaceChildren(new Option('Choose category', ''));
        options.forEach(category => {
            select.add(new Option(category.name, category.name));
        });
        if (currentValue && [...select.options].some(option => option.value === currentValue)) {
            select.value = currentValue;
        }
    });
}

async function loadCustomerCategories(force = false) {
    if (customerCategoryLoadPromise) {
        await customerCategoryLoadPromise;
        if (!force) return;
    }
    if (!force && customerCategoriesLoaded) {
        renderCustomerCategoryGrid(document.getElementById('homeCategoriesGrid'));
        renderCustomerCategoryGrid(document.getElementById('searchCategoriesGrid'));
        return;
    }
    customerCategoryLoadPromise = (async () => {
        const { listCustomerCategories } = await import('./modules/customer-auth.js');
        customerCategories = await listCustomerCategories();
        customerCategoriesLoaded = true;
        customerCategoryDirectoryError = false;
        populateUnifiedCategoryDropdowns();
        renderCustomerCategoryGrid(document.getElementById('homeCategoriesGrid'));
        renderCustomerCategoryGrid(document.getElementById('searchCategoriesGrid'));
        renderHomeRestaurants();
        if (categoryScreen?.classList.contains('active')) {
            renderCategoryContent(window.currentBrowseCategory || customerCategories[0]?.name || '');
        }
        if (document.getElementById('contentSearchScreen')?.classList.contains('active')) {
            populateSearchPopularShops();
            populateSearchAllItems();
        }
    })();
    try {
        await customerCategoryLoadPromise;
    } catch (error) {
        customerCategoryDirectoryError = true;
        renderCustomerCategoryGrid(document.getElementById('homeCategoriesGrid'));
        renderCustomerCategoryGrid(document.getElementById('searchCategoriesGrid'));
        throw error;
    } finally {
        customerCategoryLoadPromise = null;
    }
}

function getVendorLocationId(region, district, town) {
  const slug = value => String(value || '').normalize('NFKD').toLocaleLowerCase().replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return [region, district, town].map(slug).join(':');
}

function getCustomerVendorListings(categoryName) {
  const location = getSavedDeliveryLocation();
  if (!location || !getVendorLocationNode(location)) return [];
  const category = customerCategories.find(item => item.name === categoryName || item.id === categoryName);
  if (!category) return [];
  const deliveryAreaId = getVendorLocationId(location.region, location.district, location.town);
  const listings = customerCatalogVendors
      .filter(vendor =>
          (category.businessTypes || category.vendorTypes).includes(vendor.category) &&
          getVendorLocationId(vendor.region, vendor.district, vendor.town) === deliveryAreaId
      )
      .map(vendor => {
          const isBusinessCategory = category.kind === 'business';
          const products = isBusinessCategory
            ? vendor.products
            : vendor.products.filter(product => {
                const productCategory = `${product.categoryId || ''} ${product.category || ''}`.toLocaleLowerCase();
                const categoryId = String(category.id || '').toLocaleLowerCase();
                const categoryName = String(category.name || '').toLocaleLowerCase();
                const slugName = categoryName.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
                if (categoryId === 'promotions') return true;
                return productCategory.includes(categoryId) ||
                  productCategory.includes(categoryName) ||
                  productCategory.includes(slugName);
              });
          return {
              ...vendor,
              deliveryAreaLabel: vendor.town,
              products: products.map(product => ({
              ...product,
              image: product.image || '🍽️'
              }))
          };
      });
  return category.kind === 'cuisine'
      ? listings.filter(vendor => vendor.products.length > 0)
      : listings;
}

function getCustomerVendorMenu(vendor) {
  const groups = new Map();
  vendor.products.forEach(product => {
      if (!groups.has(product.category)) groups.set(product.category, []);
      groups.get(product.category).push({
          title: product.name,
          desc: product.description,
          price: product.price,
          image: product.image,
          productId: product.id,
          addons: product.addons || []
      });
  });
  return [...groups].map(([name, items]) => ({ name, items }));
}

async function loadCustomerCatalog() {
  await withAppActivity('Loading restaurants and menus…', async () => {
    try {
        const { listCustomerCatalog } = await import('./modules/customer-auth.js');
        customerCatalogVendors = await listCustomerCatalog();
        customerCatalogError = false;
    } catch (error) {
        customerCatalogError = true;
        console.error('Unable to load the live customer catalog.', error);
    }
  });

  renderHomeRestaurants();
  if (categoryScreen?.classList.contains('active')) {
      renderCategoryContent(window.currentBrowseCategory || customerCategories[0]?.name || '');
  }
  if (document.getElementById('contentSearchScreen')?.classList.contains('active')) {
      populateSearchPopularShops();
      populateSearchAllItems();
  }
  if (document.getElementById('favoritesScreen')?.classList.contains('active')) {
      renderFavorites();
  }
}

function createCustomerVendorCard(vendor, index) {
    const item = {
        name: vendor.name,
        image: getMerchantCategoryIcon(vendor.category),
        photo: getVendorCardPhoto(vendor),
        rating: 'New',
        delivery: vendor.orderingOpen
            ? 'Cash on delivery'
            : vendor.orderingEnabled ? 'Closed now' : 'Orders opening soon',
        time: `Serves ${vendor.town || 'Uganda'}`
    };
    const card = document.createElement('div');
    card.className = 'res-card animate-entry';
    card.style.animationDelay = `${index * 0.05}s`;
    card.innerHTML = `
        <div class="res-image">
          ${item.photo
            ? `<img src="${item.photo}" alt="${escapeHtml(item.name)}" loading="lazy">`
            : `<span class="vendor-category-icon" aria-hidden="true">${escapeHtml(item.image)}</span>`}
          <button class="heart-btn${favorites.has(vendor.name) ? ' liked' : ''}" type="button" data-store-name="${escapeHtml(vendor.name)}" aria-label="${favorites.has(vendor.name) ? 'Remove' : 'Add'} ${escapeHtml(vendor.name)} ${favorites.has(vendor.name) ? 'from' : 'to'} favorites" aria-pressed="${favorites.has(vendor.name)}"><svg class="heart-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7.1-4.4-9.4-8.7C.7 8.8 2.2 5 6.1 4.3c2.2-.4 4.1.7 5.9 2.7 1.8-2 3.7-3.1 5.9-2.7 3.9.7 5.4 4.5 3.5 8-2.3 4.3-9.4 8.7-9.4 8.7Z"/></svg><span class="heart-ripple" aria-hidden="true"></span></button>
        </div>
        <div class="res-name">${escapeHtml(item.name)}</div>
        <div class="pref-info">
          <span class="pref-stat"><span aria-hidden="true">👍</span>(${item.rating})</span>
          <span class="pref-stat"><span aria-hidden="true">🚴‍♂️</span>${item.delivery}</span>
          <span class="pref-stat">${escapeHtml(item.time)}</span>
        </div>
    `;
    card.querySelector('.heart-btn').addEventListener('click', event => {
        event.stopPropagation();
        toggleFavorite(vendor.name, event.currentTarget);
    });
    card.addEventListener('click', event => {
        event.stopPropagation();
        openRestaurant(vendor.name, getCustomerVendorMenu(vendor), vendor);
    });
    return card;
}

function renderCustomerVendorCards(container, vendors, emptyMessage) {
    if (!container) return;
    container.replaceChildren();
    if (!vendors.length) {
        const emptyState = document.createElement('p');
        emptyState.className = 'vendor-location-empty';
        emptyState.textContent = emptyMessage;
        container.appendChild(emptyState);
        return;
    }
    vendors.forEach((vendor, index) => container.appendChild(createCustomerVendorCard(vendor, index)));
}

function renderHomeRestaurants() {
    const location = getSavedDeliveryLocation();
    const restaurantCategory = customerCategories.find(category => category.vendorTypes.includes('Restaurant'));
    const heading = document.getElementById('homeRestaurantHeading');
    if (heading) heading.textContent = location?.town ? `Restaurants near ${location.town}` : 'Restaurants near you';
    renderCustomerVendorCards(
        document.getElementById('homeRestaurantList'),
        getCustomerVendorListings(restaurantCategory?.name || ''),
        location
            ? customerCatalogError
                ? 'The live catalog could not be loaded. Check your connection and try again.'
                : 'No restaurants are available yet. Businesses will appear here after the admin adds them.'
            : 'Choose a delivery address to see restaurants serving your area.'
    );
}

loadCustomerCatalog();

function getRegisteredVendorMenu() {
  const activeItems = merchantMenuItems.filter(item => item.active);
  const groups = new Map();
  activeItems.forEach(item => {
    const category = item.category || 'Menu';
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category).push({
      title: item.name,
      desc: item.description || '',
      price: String(item.price),
      image: item.img || item.image || '🍽️'
    });
  });
  return [...groups].map(([name, items]) => ({ name, items }));
}

function renderCategoryContent(category) {
  const selectedCategory = customerCategories.find(item => item.name === category || item.id === category);
  if (selectedCategory) window.currentBrowseCategory = selectedCategory.name;
  const browseCategory = selectedCategory?.name ||
      window.currentBrowseCategory || customerCategories[0]?.name || '';
  const config = { filters: [], brands: [], menu: [] };
  const vendors = getCustomerVendorListings(browseCategory);
  const customerLocation = getSavedDeliveryLocation();
  // Store current category for use in opening restaurants
  window.currentCategoryConfig = config;

  // Render Filters
  const filterScroll = document.querySelector('.filter-scroll');
  if(filterScroll) {
    filterScroll.innerHTML = '';
    const cuisineCategories = customerCategories.filter(item => item.kind === 'cuisine');
    cuisineCategories.forEach(cuisine => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'filter-item';
      item.classList.toggle('active', cuisine.name === browseCategory);
      const imageSource = getProductPhotoSource(cuisine.image);
      item.innerHTML = `<div class="filter-box">${imageSource ? `<img src="${escapeHtml(imageSource)}" alt="" loading="lazy">` : ''}</div><div class="filter-name">${escapeHtml(cuisine.name)}</div>`;
      item.addEventListener('click', () => {
        window.currentBrowseCategory = cuisine.name;
        renderCategoryContent(cuisine.name);
      });
      filterScroll.appendChild(item);
    });
  }

  // Render Brands
  const brandsScroll = document.getElementById('brandsScroll');
  if(brandsScroll) {
    brandsScroll.innerHTML = '';
    brandsScroll.closest('.brands-section').hidden = true;
    document.getElementById('brandsPagination')?.setAttribute('hidden', '');
    config.brands.forEach(b => {
      const container = document.createElement('div');
      container.className = 'brand-container';
      container.innerHTML = `
          <div class="brand-item">
            <div class="brand-image">${getProductPhotoSource(b.icon) ? `<img src="${escapeHtml(getProductPhotoSource(b.icon))}" alt="${escapeHtml(b.name)}" loading="lazy">` : ''}</div>
          </div>
          <div class="brand-name">${escapeHtml(b.name)}</div>
          <div class="brand-delivery-info"><span class="bike-icon">🚴‍♂️</span><span>Free delivery</span></div>
      `;
      container.addEventListener('click', () => openRestaurant(b.name, config.menu));
      brandsScroll.appendChild(container);
    });
  }

  // Render Restaurants / Items
  const restaurantList = document.getElementById('restaurantList');
  if(restaurantList) {
    const restaurantHeading = restaurantList.closest('.restaurant-list-section')?.querySelector('h3');
    if (restaurantHeading) restaurantHeading.textContent = `Vendors delivering to ${customerLocation?.town || 'your area'}`;
    renderCustomerVendorCards(
        restaurantList,
        vendors,
        customerLocation
            ? customerCatalogError
                ? 'The live catalog could not be loaded. Check your connection and try again.'
                : 'No businesses are available yet. They will appear here after the admin adds them.'
            : 'Choose a delivery address to see vendors serving your area.'
    );
  }

  // Hide unlocated sample vendor rows until they have structured service areas.
  const prefScroll = document.getElementById('prefScroll');
  if(prefScroll) {
    prefScroll.innerHTML = '';
    prefScroll.previousElementSibling?.setAttribute('hidden', '');
    prefScroll.setAttribute('hidden', '');
    const prefPagination = document.getElementById('prefPagination');
    if(prefPagination) prefPagination.setAttribute('hidden', '');
  }
  
}

function showDetailScreen(title) {
  // Update content
  catTitle.textContent = title;
  
  // Render dynamic content
  renderCategoryContent(title);

  // Update address in category screen
  const addrText = document.getElementById('selectedAddressText').textContent;
  document.getElementById('catAddressText').textContent = addrText;

  // Hide map and add button
  hideMap();
  updateAddAddressBtn();

  // Add 'active' class to show the screen
  categoryScreen.classList.add('active');
    rememberLastScreen('category', { title });
}

// Category Filter Bubbles
document.querySelectorAll('.filter-item').forEach(item => {
  item.addEventListener('click', () => {
    const name = item.querySelector('.filter-name').textContent;
    showDetailScreen(name);
  });
});

// Text Filters
document.querySelectorAll('.text-filter-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    showDetailScreen(btn.textContent.trim());
  });
});

// Popular Brands
document.querySelectorAll('.brand-container').forEach(container => {
  container.addEventListener('click', () => {
    const name = container.querySelector('.brand-name').textContent;
    openRestaurant(name);
  });
});

catBackBtn.addEventListener('click', navigateBack);

/* Restaurant Screen Logic */
const restaurantScreen = document.getElementById('restaurantScreen');
document.getElementById('resMenuNav')?.replaceChildren();
document.getElementById('resMenuContent')?.replaceChildren();
const resBackBtn = document.getElementById('resBackBtn');
const resCloseBtn = document.getElementById('resCloseBtn');
const resShareBtn = document.getElementById('resShareBtn');
const resProfileBtn = document.getElementById('resProfileBtn');
const resNotificationsBtn = document.getElementById('resNotificationsBtn');
const catProfileBtn = document.getElementById('catProfileBtn');
const catNotificationsBtn = document.getElementById('catNotificationsBtn');

if (resProfileBtn) resProfileBtn.addEventListener('click', openProfile);
if (catProfileBtn) catProfileBtn.addEventListener('click', openProfile);
async function enableCustomerOrderNotifications(event) {
    const button = event.currentTarget;
    if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) {
        showToast('Order notifications are not supported by this browser.');
        return;
    }
    button.disabled = true;
    try {
        const permission = Notification.permission === 'granted'
            ? 'granted'
            : await Notification.requestPermission();
        if (permission !== 'granted') {
            showToast('Allow notifications in your browser settings to receive order updates.');
            return;
        }
        const { enablePushNotifications } = await import('./modules/firebase-push.js');
        await withAppActivity('Enabling order notifications…', () =>
            enablePushNotifications({ appUpdates: false, marketing: false })
        );
        showToast('Order status notifications are enabled on this device.');
    } catch (error) {
        console.error('Unable to enable customer order notifications.', error);
        showToast(error.message || 'Order notifications could not be enabled. Please try again.');
    } finally {
        button.disabled = false;
    }
}
if (resNotificationsBtn) resNotificationsBtn.addEventListener('click', enableCustomerOrderNotifications);
if (catNotificationsBtn) catNotificationsBtn.addEventListener('click', enableCustomerOrderNotifications);

function openRestaurant(name, menuData, vendor = null) {
  if (customerNavigationOrigin === 'discover-category') customerNavigationOrigin = 'category-discover';
  else if (customerNavigationOrigin === 'home') customerNavigationOrigin = 'category-home';
  document.getElementById('resScreenName').textContent = name;
    rememberLastScreen('restaurant', { name });

  const navContainer = document.getElementById('resMenuNav');
  const contentContainer = document.getElementById('resMenuContent');
  navContainer.replaceChildren();
  contentContainer.replaceChildren();
  
  const menu = menuData || [];
  const restaurantCoverPhoto = getProductPhotoSource(vendor?.coverPhotoUrl || vendor?.image);
  const restaurantProfilePhoto = getProductPhotoSource(vendor?.profilePhotoUrl || vendor?.image);
  const coverImage = document.getElementById('resCoverImage');
  const profileImage = document.getElementById('resProfileImage');
  if (coverImage) {
      if (restaurantCoverPhoto) coverImage.src = restaurantCoverPhoto;
      else coverImage.removeAttribute('src');
      coverImage.alt = `${name} cover`;
  }
  if (profileImage) {
      if (restaurantProfilePhoto) profileImage.src = restaurantProfilePhoto;
      else profileImage.removeAttribute('src');
      profileImage.alt = `${name} profile`;
  }
  
  const canOrderFromVendor = vendor?.orderingEnabled === true &&
      vendor.orderingOpen === true;
  const orderingNotice = document.createElement('p');
  orderingNotice.className = 'catalog-ordering-notice';
  orderingNotice.textContent = canOrderFromVendor
      ? 'Cash on delivery is available for this verified merchant.'
      : vendor?.orderingEnabled
              ? 'This business is currently closed to new orders. You can browse its menu and try again later.'
          : 'This menu is for browsing only. Choose a verified live merchant to place an order.';
  contentContainer.appendChild(orderingNotice);

  const allNavItem = document.createElement('div');
  allNavItem.className = 'res-menu-item active';
  allNavItem.dataset.menuCategory = 'all';
  allNavItem.textContent = 'All';
  navContainer.appendChild(allNavItem);
  
  menu.forEach(category => {
      // Nav Item
      const navItem = document.createElement('div');
      navItem.className = 'res-menu-item';
      navItem.dataset.menuCategory = category.name;
      navItem.textContent = category.name;
      navContainer.appendChild(navItem);
      
      // Content Category Title
      const catTitle = document.createElement('div');
      catTitle.className = 'res-category-title';
      catTitle.textContent = category.name;
      contentContainer.appendChild(catTitle);
      
      // Content Items
      category.items.forEach(item => {
          const numericPrice = Number(item.price);
          const priceText = Number.isSafeInteger(numericPrice)
              ? `USh ${numericPrice.toLocaleString('en-UG')}`
              : String(item.price);
          const itemCard = document.createElement('div');
          itemCard.className = 'res-item-card';
          itemCard.dataset.orderable = String(canOrderFromVendor && typeof item.productId === 'string');
          itemCard.dataset.productId = item.productId || '';
          itemCard.dataset.merchantId = vendor?.id || '';
          itemCard.dataset.price = Number.isFinite(numericPrice) ? String(numericPrice) : '';
          itemCard.dataset.addons = JSON.stringify(item.addons || []);
          itemCard.innerHTML = `
            <div class="res-item-info">
                <div class="res-item-title">${escapeHtml(item.title)}</div>
                <div class="res-item-desc">${escapeHtml(item.desc)}</div>
                <div class="res-item-price-row">
                    ${item.oldPrice ? `<span class="res-item-old-price">${escapeHtml(item.oldPrice)}</span>` : ''}
                    <span class="res-item-current-price">${escapeHtml(priceText)}</span>
                </div>
            </div>
            <div class="res-item-img-box">
                ${getProductPhotoSource(item.image)
                  ? `<img class="res-menu-photo" src="${escapeHtml(getProductPhotoSource(item.image))}" alt="${escapeHtml(item.title)}" loading="lazy">`
                  : `<span class="res-menu-photo-placeholder" aria-hidden="true">${escapeHtml(item.image || '🍽️')}</span>`}
                <div class="res-item-add-btn${canOrderFromVendor ? '' : ' is-disabled'}" aria-hidden="true"><span class="initial-plus">${canOrderFromVendor ? '+' : '—'}</span><div class="quantity-selector"><span class="quantity-btn minus">-</span><span class="quantity-value">1</span><span class="quantity-btn plus">+</span></div></div>
            </div>
          `;
          contentContainer.appendChild(itemCard);
      });
  });

  restaurantScreen.classList.add('active');
  // Reset scroll and parallax on open
  restaurantScreen.scrollTop = 0;
  const bg = restaurantScreen.querySelector('.res-cover-bg');
  if (bg) bg.style.transform = 'translateY(0px)';
  updateCartView();
}

// Parallax effect for restaurant header & Back to Top Logic
const resCoverBg = restaurantScreen.querySelector('.res-cover-bg');
const resBackToTopBtn = document.getElementById('resBackToTopBtn');
const resMenuNavSticky = document.getElementById('resMenuNav');

if (restaurantScreen && resCoverBg) {
    restaurantScreen.addEventListener('scroll', () => {
        const scrollTop = restaurantScreen.scrollTop;
        resCoverBg.style.transform = `translateY(${scrollTop * 0.5}px)`;
        
        if (resBackToTopBtn && resMenuNavSticky) {
            // Check if navbar is stuck (at top). getBoundingClientRect().top will be <= 0 (or close to 0 due to borders)
            const navRect = resMenuNavSticky.getBoundingClientRect();
            // Using 1px buffer
            if (navRect.top <= 1) resBackToTopBtn.classList.add('visible');
            else resBackToTopBtn.classList.remove('visible');
        }
    }, { passive: true }); // Use passive listener for scroll performance
}

if (resBackToTopBtn) { resBackToTopBtn.addEventListener('click', () => restaurantScreen.scrollTo({ top: 0, behavior: 'smooth' })); }

if (resBackBtn) {
  resBackBtn.addEventListener('click', () => {
    closeRestaurantAndReturn();
  });
}

if (resCloseBtn) {
  resCloseBtn.addEventListener('click', () => {
    closeRestaurantAndReturn();
  });
}

if (resShareBtn) {
  resShareBtn.addEventListener('click', () => {
    void popupAlert('Share unavailable', 'Share functionality is coming soon.', 'info');
  });
}

/* Populate Preferences */
// Pref logic moved to renderCategoryContent
const prefScroll = document.getElementById('prefScroll'); // Just reference

  // See All Button Logic
  const prefSeeAllBtn = document.getElementById('prefSeeAllBtn');
  if(prefSeeAllBtn){
    prefSeeAllBtn.addEventListener('click', () => {
      prefScroll.classList.toggle('expanded');
      prefPagination.classList.toggle('hidden');
      if(prefScroll.classList.contains('expanded')){
        prefSeeAllBtn.textContent = 'Show Less';
      } else {
        prefSeeAllBtn.textContent = 'See All';
        prefScroll.scrollTo({left: 0});
      }
    });
  }

  // See All Button Logic for Brands
  const brandsSeeAllBtn = document.getElementById('brandsSeeAllBtn');
  const brandsScrollForSeeAll = document.getElementById('brandsScroll');
  const brandsPaginationForSeeAll = document.getElementById('brandsPagination');
  if(brandsSeeAllBtn && brandsScrollForSeeAll && brandsPaginationForSeeAll){
    brandsSeeAllBtn.addEventListener('click', () => {
      brandsScrollForSeeAll.classList.toggle('expanded');
      brandsPaginationForSeeAll.classList.toggle('hidden');
      if(brandsScrollForSeeAll.classList.contains('expanded')){
        brandsSeeAllBtn.textContent = 'Show Less';
      } else {
        brandsSeeAllBtn.textContent = 'See All';
        brandsScrollForSeeAll.scrollTo({left: 0});
      }
    });
  }
  // Add click listener for pref items
  prefScroll.addEventListener('click', (e) => {
    const card = e.target.closest('.pref-card');
    if(card){
      const name = card.querySelector('.res-name').textContent;
      openRestaurant(name, window.currentCategoryConfig?.menu);
    }
  });

/* Initialize Popular Brands Carousel */
const brandsScroll = document.querySelector('.brands-scroll');
const brandsPagination = document.getElementById('brandsPagination');
if(brandsScroll && brandsPagination) {
  const brands = brandsScroll.querySelectorAll('.brand-container');
  
  // Create dots
  brands.forEach((brand, index) => {
    const dot = document.createElement('div');
    dot.className = 'brands-dot';
    if(index === 0) { dot.classList.add('active'); brand.classList.add('in-focus'); }
    brandsPagination.appendChild(dot);
  });

  // Center Tracking for Brands
  const updateActiveBrand = () => {
    const containerRect = brandsScroll.getBoundingClientRect();
    const containerCenter = containerRect.left + containerRect.width / 2;
    
    let closestBrand = null;
    let minDistance = Infinity;
    let closestIndex = 0;

    brands.forEach((brand, index) => {
      const rect = brand.getBoundingClientRect();
      const center = rect.left + rect.width / 2;
      const dist = Math.abs(center - containerCenter);
      if(dist < minDistance) {
        minDistance = dist;
        closestBrand = brand;
        closestIndex = index;
      }
    });

    brands.forEach(b => b.classList.remove('in-focus'));
    if(closestBrand) closestBrand.classList.add('in-focus');
    
    const dots = brandsPagination.querySelectorAll('.brands-dot');
    dots.forEach(d => d.classList.remove('active'));
    if(dots[closestIndex]) dots[closestIndex].classList.add('active');
  };

  brandsScroll.addEventListener('scroll', () => {
    window.requestAnimationFrame(updateActiveBrand);
  });
  
  // Init
  setTimeout(updateActiveBrand, 100);
}

/* Populate Vertical Restaurant List */
// Restaurant List population logic moved to renderCategoryContent
const restaurantList = document.getElementById('restaurantList');
if(restaurantList){
  restaurantList.classList.add('restaurant-list');
  restaurantList.addEventListener('click', function(e) {
    const heartBtn = e.target.closest('.heart-btn');
    if (heartBtn) {
      e.preventDefault(); e.stopPropagation();
      const card = heartBtn.closest('.res-card');
      const resName = card.querySelector('.res-name').textContent;
      toggleFavorite(resName, heartBtn);
    }
    else {
      const card = e.target.closest('.res-card');
      if(card){
        const name = card.querySelector('.res-name').textContent;
        openRestaurant(name, window.currentCategoryConfig?.menu);
      }
    }
  });
}

/* Sticky Search Bar Logic */
const catContent = document.querySelector('.cat-content');
const catHeader = document.querySelector('.cat-header');
const searchWrapper = document.querySelector('.cat-search-wrapper');
const headerSearchInput = document.getElementById('headerSearchInput');
const mainCatSearchInput = document.getElementById('mainCatSearchInput');

if(catContent && catHeader && searchWrapper){
  catContent.addEventListener('scroll', () => {
    const wrapperTop = searchWrapper.getBoundingClientRect().top;
    const headerBottom = catHeader.getBoundingClientRect().bottom;
    // If search wrapper scrolls up behind header, stick the header search
    if (wrapperTop < headerBottom - 20) { 
      catHeader.classList.add('stuck');
    } else {
      catHeader.classList.remove('stuck');
    }
  });
}
// Sync inputs
if(headerSearchInput && mainCatSearchInput){
  const filterRestaurants = (query) => {
    const cards = document.querySelectorAll('#restaurantList .res-card');
    cards.forEach(card => {
        const name = card.querySelector('.res-name').textContent.toLowerCase();
        if(name.includes(query.toLowerCase())) card.style.display = 'flex';
        else card.style.display = 'none';
    });
  };
  headerSearchInput.addEventListener('input', (e) => { mainCatSearchInput.value = e.target.value; filterRestaurants(e.target.value); });
  mainCatSearchInput.addEventListener('input', (e) => { headerSearchInput.value = e.target.value; filterRestaurants(e.target.value); });
}

/* Restaurant Menu Nav Logic */
const resMenuNav = document.getElementById('resMenuNav');
if (resMenuNav) {
    resMenuNav.addEventListener('click', (e) => {
        const navItem = e.target.closest('.res-menu-item');
        if (navItem && resMenuNav.contains(navItem)) {
            resMenuNav.querySelectorAll('.res-menu-item').forEach(item => item.classList.remove('active'));
            navItem.classList.add('active');

            // Auto-scroll the navigation bar to center the clicked item.
            // This ensures the active item is always visible.
            navItem.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
            
            if (navItem.dataset.menuCategory === 'all') {
                restaurantScreen.querySelector('.res-category-title')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                return;
            }

            const targetName = navItem.dataset.menuCategory;
            const titles = document.querySelectorAll('.res-category-title');
            for (const title of titles) {
                if (title.textContent.trim() === targetName) {
                    title.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    break;
                }
            }
        }
    });
}

/* Restaurant Menu Item Add/Quantity Logic & Dish Detail */
const resMenuContent = document.getElementById('resMenuContent');
const dishDetailScreen = document.getElementById('dishDetailScreen');
const dishCloseBtn = document.getElementById('dishCloseBtn');

const viewCartBtn = document.getElementById('viewCartBtn');
function updateCartView() {
    if (!viewCartBtn) return;

    const restaurantScreen = document.getElementById('restaurantScreen');
    if (cart.length === 0 || !restaurantScreen.classList.contains('active')) {
        viewCartBtn.classList.remove('active');
        // Using display none via class logic, ensuring it hides
        viewCartBtn.style.display = 'none'; 
    }

    const cartSummary = computeCartSummary(cart);
    const totalItems = cartSummary.itemCount;
    const totalPrice = cartSummary.total;

    if (totalItems > 0 && restaurantScreen.classList.contains('active')) {
        document.getElementById('cartItemCount').textContent = totalItems;
        viewCartBtn.style.display = 'flex';
        setTimeout(() => viewCartBtn.classList.add('active'), 10);
    } else {
        viewCartBtn.classList.remove('active');
        viewCartBtn.style.display = 'none';
    }

    if (totalPrice > 0 && document.getElementById('cartTotalAmount')) {
        document.getElementById('cartTotalAmount').textContent = totalPrice.toFixed(2);
    }
}

function updateDishDetailTotal() {
    if (!dishDetailScreen || !dishDetailScreen.classList.contains('active')) return;

    const priceEl = document.getElementById('dishDetailPrice');
    const quantityEl = dishDetailScreen.querySelector('.quantity-value-large');
    const addToCartBtn = dishDetailScreen.querySelector('.add-to-cart-large-btn');

    const rawBasePrice = priceEl.dataset.price.trim();
    if (!rawBasePrice) return;
    const basePrice = Number(rawBasePrice);
    const quantity = parseInt(quantityEl.textContent, 10);

    if (!Number.isFinite(basePrice) || !Number.isSafeInteger(quantity) || quantity < 1) return;

    const addons = [...dishDetailScreen.querySelectorAll('.addon-checkbox:checked')].map(checkbox => {
        const addon = checkbox.closest('.addon-item');
        return {
            name: addon.querySelector('.addon-name').textContent,
            price: Number(addon.querySelector('.addon-price').dataset.price)
        };
    });
    const total = getCartItemTotal({ basePrice, quantity, addons });
    priceEl.textContent = `Total: ${formatCurrency(total)}`;

    if (dishDetailScreen.dataset.orderable === 'true') addToCartBtn.textContent = 'Add to cart';
}

function openDishDetail(itemCard) {
    if (!dishDetailScreen) return;

    // Extract data from the clicked card
    const title = itemCard.querySelector('.res-item-title').textContent;
    const desc = itemCard.querySelector('.res-item-desc').textContent;
    const price = itemCard.querySelector('.res-item-current-price').textContent;
    // Clone the node to safely get the emoji without the button
    const imgBoxClone = itemCard.querySelector('.res-item-img-box').cloneNode(true);
    imgBoxClone.querySelector('.res-item-add-btn').remove();
    const image = imgBoxClone.innerHTML.trim();

    // Populate the detail screen
    document.getElementById('dishDetailTitle').textContent = title;
    document.getElementById('dishDetailDesc').textContent = desc;
    const detailPrice = document.getElementById('dishDetailPrice');
    detailPrice.textContent = price;
    detailPrice.dataset.price = itemCard.dataset.price || price;
    dishDetailScreen.dataset.orderable = itemCard.dataset.orderable;
    dishDetailScreen.dataset.productId = itemCard.dataset.productId;
    dishDetailScreen.dataset.merchantId = itemCard.dataset.merchantId;
    const addToCartButton = dishDetailScreen.querySelector('.add-to-cart-large-btn');
    const canOrder = itemCard.dataset.orderable === 'true';
    addToCartButton.disabled = !canOrder;
    addToCartButton.textContent = canOrder ? 'Add to cart' : 'Orders not available';
    const addonSection = document.getElementById('dishDetailAddons');
    const addonOptions = document.getElementById('dishDetailAddonOptions');
    if (addonOptions) {
        addonOptions.replaceChildren();
        let addons = [];
        try {
            addons = JSON.parse(itemCard.dataset.addons || '[]');
        } catch (error) {
            console.error('The menu item add-on data is invalid.', error);
        }
        addons.forEach(addon => {
            if (!addon || typeof addon.id !== 'string' || typeof addon.name !== 'string' ||
                !Number.isSafeInteger(addon.price) || addon.price < 1) return;
            const label = document.createElement('label');
            label.className = 'addon-item';
            const info = document.createElement('div');
            info.className = 'addon-info';
            const name = document.createElement('span');
            name.className = 'addon-name';
            name.textContent = addon.name;
            const price = document.createElement('span');
            price.className = 'addon-price';
            price.dataset.price = String(addon.price);
            price.textContent = `+ ${formatCurrency(addon.price)}`;
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.className = 'addon-checkbox';
            checkbox.dataset.addonId = addon.id;
            const customCheckbox = document.createElement('span');
            customCheckbox.className = 'custom-checkbox';
            info.append(name, price);
            label.append(info, checkbox, customCheckbox);
            addonOptions.appendChild(label);
        });
    }
    if (addonSection) addonSection.hidden = !canOrder || !addonOptions?.childElementCount;
    document.getElementById('dishDetailImage').innerHTML = image;

    // Reset quantity
    dishDetailScreen.querySelector('.quantity-value-large').textContent = '1';

    // Uncheck all addons
    dishDetailScreen.querySelectorAll('.addon-checkbox').forEach(checkbox => {
        checkbox.checked = false;
    });

    // Show the screen
    dishDetailScreen.classList.add('active');

    // Reset image transform for parallax
    const dishImage = document.getElementById('dishDetailImage');
    if(dishImage) {
        dishImage.style.transform = '';
        dishImage.style.transition = ''; 
    }

    // Update total after screen is active and populated
    updateDishDetailTotal();
}

function closeDishDetail() {
    if (dishDetailScreen) {
        dishDetailScreen.classList.remove('active');
    }
}

if (dishCloseBtn) {
    dishCloseBtn.addEventListener('click', closeDishDetail);
}

// Dish Detail Parallax
const dishContent = document.querySelector('.dish-content');
const dishImage = document.getElementById('dishDetailImage');
if (dishContent && dishImage) {
    dishContent.addEventListener('scroll', () => {
        const sc = dishContent.scrollTop;
        if (dishDetailScreen.classList.contains('active')) {
             if (sc > 5) dishImage.style.transition = 'none'; // Disable transition during scroll to avoid jank
             dishImage.style.transform = `translateY(${sc * 0.4}px) scale(1)`;
        }
    }, { passive: true });
}

const addonsContainer = document.getElementById('dishDetailAddons');
if (addonsContainer) {
    addonsContainer.addEventListener('change', updateDishDetailTotal);
}


// Add event listener to the footer for quantity changes
const dishFooter = dishDetailScreen.querySelector('.dish-footer');
if (dishFooter) {
    dishFooter.addEventListener('click', (e) => {
        const quantityEl = dishFooter.querySelector('.quantity-value-large');
        if (!quantityEl) return;
        let quantity = parseInt(quantityEl.textContent, 10);

        if (e.target.classList.contains('plus')) {
            if (quantity >= 30) {
                showToast('You can order up to 30 of each menu item.');
                return;
            }
            quantityEl.textContent = quantity + 1;
            updateDishDetailTotal();
        } else if (e.target.classList.contains('minus')) {
            if (quantity > 1) {
                quantityEl.textContent = quantity - 1;
                updateDishDetailTotal();
            }
        } else if (e.target.classList.contains('add-to-cart-large-btn')) {
            if (e.target.disabled || dishDetailScreen.dataset.orderable !== 'true') return;
            const title = document.getElementById('dishDetailTitle').textContent;
            const basePrice = Number(document.getElementById('dishDetailPrice').dataset.price);
            const currentQuantity = parseInt(quantityEl.textContent, 10);
            const image = document.getElementById('dishDetailImage').innerHTML;
            
            const selectedAddons = [];
            dishDetailScreen.querySelectorAll('.addon-checkbox:checked').forEach(checkbox => {
                const item = checkbox.closest('.addon-item');
                selectedAddons.push({
                    id: checkbox.dataset.addonId,
                    name: item.querySelector('.addon-name').textContent,
                    price: parseFloat(item.querySelector('.addon-price').dataset.price)
                });
            });

            cart.push({
                title,
                basePrice,
                quantity: currentQuantity,
                addons: selectedAddons,
                image,
                productId: dishDetailScreen.dataset.productId,
                merchantId: dishDetailScreen.dataset.merchantId
            });
            trackConversionEvent('cart_add', {
                merchantId: dishDetailScreen.dataset.merchantId || '',
                productId: dishDetailScreen.dataset.productId || ''
            });
            updateCartView();
            closeDishDetail();
        }
    });
}

if (resMenuContent) {
    resMenuContent.addEventListener('click', (e) => {
        const itemCard = e.target.closest('.res-item-card');

        // If a card was clicked (including its add button), open the detail screen
        if (itemCard) {
            openDishDetail(itemCard);
        }
    });
}

/* Toast Function */
function showToast(message, tone = 'info') {
    const toast = document.getElementById("toast");
    if (!toast) return;
    const icons = { success:'✓', warning:'!', error:'×', info:'i' };
    toast.className = "app-toast show";
    toast.dataset.tone = tone;
    toast.innerHTML = `<span class="app-toast-icon">${icons[tone] || icons.info}</span><span>${escapeHtml(message)}</span>`;
    window.clearTimeout(toast.dataset.timeoutId);
    toast.dataset.timeoutId = String(window.setTimeout(() => {
        toast.className = "app-toast";
    }, tone === 'error' ? 5000 : 3200));
}

const appPopupToastQueue = [];
let appPopupToastShowing = false;
function queueToast(message, tone = 'info', action = null) {
    appPopupToastQueue.push({ message, tone, action });
    if (appPopupToastShowing) return;
    appPopupToastShowing = true;
    const next = appPopupToastQueue.shift();
    showToast(next.message, next.tone);
    window.setTimeout(() => {
        appPopupToastShowing = false;
        if (appPopupToastQueue.length) queueToast(appPopupToastQueue[0].message, appPopupToastQueue[0].tone, appPopupToastQueue[0].action);
    }, next.tone === 'error' ? 5000 : 3200);
}

function showStatusBanner(message, tone = 'info', persistent = true) {
    const banner = document.getElementById('appStatusBanner');
    if (!banner) return;
    banner.hidden = false;
    banner.dataset.tone = tone;
    banner.textContent = message;
    if (!persistent) window.setTimeout(() => { banner.hidden = true; }, 5000);
}

function hideStatusBanner() {
    const banner = document.getElementById('appStatusBanner');
    if (banner) banner.hidden = true;
}

function showProgress(title, message) {
    const popup = document.getElementById('appProgressPopup');
    if (!popup) return;
    document.getElementById('appProgressTitle').textContent = title;
    document.getElementById('appProgressMessage').textContent = message;
    popup.hidden = false;
}

function hideProgress() {
    const popup = document.getElementById('appProgressPopup');
    if (popup) popup.hidden = true;
}

function showEmergency(title, message, actionLabel = 'Review now', action = null) {
    const alert = document.getElementById('appEmergencyAlert');
    if (!alert) return;
    document.getElementById('appEmergencyTitle').textContent = title;
    document.getElementById('appEmergencyMessage').textContent = message;
    document.getElementById('appEmergencyAction').textContent = actionLabel;
    alert.hidden = false;
    document.getElementById('appEmergencyAction').onclick = () => {
        alert.hidden = true;
        if (typeof action === 'function') action();
    };
    document.getElementById('appEmergencyDismiss').onclick = () => { alert.hidden = true; };
}

function openActionSheet(title, actions) {
    return new Promise(resolve => {
        const sheet = document.getElementById('appActionSheet');
        const backdrop = document.getElementById('appActionSheetBackdrop');
        const host = document.getElementById('appActionSheetActions');
        if (!sheet || !backdrop || !host) return resolve(null);
        document.getElementById('appActionSheetTitle').textContent = title;
        host.innerHTML = actions.map((action,index)=>`<button type="button" class="app-action-sheet-action ${action.danger?'danger':''}" data-action-index="${index}">${escapeHtml(action.label)}</button>`).join('');
        sheet.hidden = false;
        backdrop.hidden = false;
        const finish = value => {
            sheet.hidden = true;
            backdrop.hidden = true;
            resolve(value);
        };
        host.onclick = event => {
            const button = event.target.closest('[data-action-index]');
            if (button) finish(actions[Number(button.dataset.actionIndex)].value);
        };
        backdrop.onclick = () => finish(null);
    });
}

const appNotifications = [];
function addAppNotification({ title, message, tone = 'info', entity = '', action = null }) {
    appNotifications.unshift({ id: crypto.randomUUID?.() || String(Date.now()), title, message, tone, entity, action, read:false, at:new Date().toISOString() });
    renderNotificationCenter();
}

function renderNotificationCenter(filter = 'all') {
    const list = document.getElementById('appNotificationCenterList');
    const unread = document.getElementById('appNotificationUnread');
    const bell = document.getElementById('appNotificationBell');
    if (!list || !unread || !bell) return;
    const unreadCount = appNotifications.filter(item => !item.read).length;
    unread.textContent = String(unreadCount);
    unread.hidden = unreadCount === 0;
    bell.hidden = false;
    const filtered = appNotifications.filter(item => filter === 'all' || (filter === 'unread' && !item.read) || (filter === 'alert' && ['warning','error','urgent'].includes(item.tone)));
    list.innerHTML = filtered.length ? filtered.map(item=>`<article class="app-notification-item ${item.read?'':'unread'}" data-notification-id="${item.id}"><span class="app-notification-item-icon">${item.tone==='error'||item.tone==='urgent'?'!':item.tone==='success'?'✓':'i'}</span><div><strong>${escapeHtml(item.title)}</strong><p>${escapeHtml(item.message)}</p><small>${escapeHtml(item.entity)} · ${new Date(item.at).toLocaleString('en-UG')}</small></div></article>`).join('') : '<div class="app-dashboard-empty">No notifications.</div>';
}

document.getElementById('appNotificationBell')?.addEventListener('click', () => {
    document.getElementById('appNotificationCenter').hidden = false;
    renderNotificationCenter();
});
document.getElementById('appNotificationCenterClose')?.addEventListener('click', () => {
    document.getElementById('appNotificationCenter').hidden = true;
});
document.querySelectorAll('[data-notification-filter]').forEach(button => button.addEventListener('click', () => {
    document.querySelectorAll('[data-notification-filter]').forEach(item=>item.classList.toggle('active',item===button));
    renderNotificationCenter(button.dataset.notificationFilter);
}));
document.getElementById('appNotificationMarkAll')?.addEventListener('click', () => {
    appNotifications.forEach(item=>{item.read=true;}); renderNotificationCenter();
});
document.getElementById('appNotificationClear')?.addEventListener('click', () => {
    for(let index=appNotifications.length-1;index>=0;index--) if(appNotifications[index].read) appNotifications.splice(index,1);
    renderNotificationCenter();
});

function openAppPopup({ title, message, tone = 'info', confirmLabel = 'Confirm', cancelLabel = 'Cancel', input = false, inputLabel = '', inputPlaceholder = '', inputRequired = false }) {
    return new Promise(resolve => {
        const dialog = document.createElement('dialog');
        dialog.className = 'app-popup-dialog';
        dialog.dataset.tone = tone;
        dialog.setAttribute('aria-labelledby', 'appPopupTitle');
        dialog.setAttribute('aria-describedby', 'appPopupMessage');
        const icon = tone === 'success' ? '✓' : tone === 'warning' ? '!' : tone === 'error' || tone === 'destructive' ? '×' : 'i';
        dialog.innerHTML = `<div class="app-popup-panel"><div class="app-popup-icon">${icon}</div><h2 class="app-popup-title" id="appPopupTitle">${escapeHtml(title)}</h2><p class="app-popup-message" id="appPopupMessage">${escapeHtml(message)}</p>${input ? `<label>${escapeHtml(inputLabel)}<input class="app-popup-input" type="text" placeholder="${escapeHtml(inputPlaceholder)}"></label>` : ''}<div class="app-popup-actions"><button type="button" class="app-popup-cancel">${escapeHtml(cancelLabel)}</button><button type="button" class="app-popup-confirm">${escapeHtml(confirmLabel)}</button></div></div>`;
        const inputElement = dialog.querySelector('.app-popup-input');
        const finish = value => {
            dialog.close();
            dialog.remove();
            resolve(value);
        };
        dialog.querySelector('.app-popup-cancel').addEventListener('click', () => finish(input ? null : false));
        dialog.querySelector('.app-popup-confirm').addEventListener('click', () => {
            const value = input ? inputElement.value.trim() : true;
            if (inputRequired && !value) {
                inputElement.focus();
                inputElement.setCustomValidity('This value is required.');
                inputElement.reportValidity();
                return;
            }
            finish(value);
        });
        dialog.addEventListener('cancel', event => {
            event.preventDefault();
            finish(input ? null : false);
        });
        document.body.appendChild(dialog);
        dialog.showModal();
        (inputElement || dialog.querySelector('.app-popup-cancel')).focus();
    });
}

function popupAlert(title, message, tone = 'info') {
    return openAppPopup({ title, message, tone, confirmLabel: 'OK', cancelLabel: 'Close' });
}

function popupConfirm(title, message, confirmLabel = 'Confirm', tone = 'destructive') {
    return openAppPopup({ title, message, tone, confirmLabel, cancelLabel: 'Cancel' });
}

function popupPrompt(title, message, inputLabel = 'Value', inputPlaceholder = '', confirmLabel = 'Submit', inputRequired = true) {
    return openAppPopup({ title, message, tone:'warning', confirmLabel, cancelLabel:'Cancel', input:true, inputLabel, inputPlaceholder, inputRequired });
}

function popupPermission(title, message, allowLabel = 'Allow', denyLabel = 'Not now') {
    return openAppPopup({ title, message, tone:'info', confirmLabel:allowLabel, cancelLabel:denyLabel });
}

function popupLoading(title, message) {
    showProgress(title, message);
    return () => hideProgress();
}

// --- Cart and checkout flow ---
/* Cart Screen Logic */
const cartScreen = document.getElementById('cartScreen');
const cartBackBtn = document.getElementById('cartBackBtn');

function openCart() {
    setCustomerBottomNavActive('cart');
    const cartContent = document.getElementById('cartContent');
    const cartTotalAmount = document.getElementById('cartTotalAmount');
    const checkoutButton = document.querySelector('.checkout-btn');
    
    cartContent.innerHTML = '';
    const grandTotal = computeCartSummary(cart).subtotal;

    if (cart.length === 0) {
        cartContent.innerHTML = '<div style="text-align:center; margin-top:50px; color:#999; font-size: 1.1em;">Your cart is empty</div>';
    } else {
        cart.forEach((item, index) => {
            const itemTotal = getCartItemTotal(item);
            let detailsHtml = '';
            
            if (item.addons && item.addons.length > 0) {
                item.addons.forEach(addon => {
                    detailsHtml += `<div>+ ${escapeHtml(addon.name)} (${formatCurrency(Number(addon.price || 0))})</div>`;
                });
            }

            const div = document.createElement('div');
            div.className = 'cart-item';
            div.innerHTML = `
                <div class="cart-item-img-box">${item.image || '🍽️'}</div>
                <div class="cart-item-info" style="flex:1;">
                    <div class="cart-item-header">${escapeHtml(item.title)}</div>
                    <div class="cart-item-details">${detailsHtml}</div>
                    <div class="cart-controls">
                        <button class="cart-control-btn minus" type="button" data-index="${index}" aria-label="Decrease ${escapeHtml(item.title)} quantity">−</button>
                        <span class="cart-quantity-text" aria-live="polite">${item.quantity}</span>
                        <button class="cart-control-btn plus" type="button" data-index="${index}" aria-label="Increase ${escapeHtml(item.title)} quantity">+</button>
                    </div>
                </div>
                <div style="display:flex; flex-direction:column; align-items:flex-end; justify-content:space-between; gap:10px;">
                    <div class="cart-item-price">${formatCurrency(itemTotal)}</div>
                    <button class="cart-control-btn delete" type="button" data-index="${index}" aria-label="Remove ${escapeHtml(item.title)} from cart">🗑️</button>
                </div>
            `;
            cartContent.appendChild(div);
        });

        const addMoreBtn = document.createElement('div');
        addMoreBtn.className = 'add-more-items-btn';
        addMoreBtn.textContent = 'Add More Items';
        addMoreBtn.addEventListener('click', () => {
            cartScreen.classList.remove('active');
            rememberLastScreen('restaurant', { name: document.getElementById('resScreenName').textContent });
        });
        cartContent.appendChild(addMoreBtn);

    }

    cartTotalAmount.textContent = formatCurrency(grandTotal);
    checkoutButton.disabled = cart.length === 0;
    cartScreen.classList.add('active');
    rememberLastScreen('cart');
}

/* Cart Actions (Delegation) */
document.getElementById('cartContent').addEventListener('click', (e) => {
    const btn = e.target.closest('.cart-control-btn');
    if (!btn) return;
    
    const index = parseInt(btn.dataset.index, 10);
    
    if (btn.classList.contains('plus')) {
        if (Number(cart[index].quantity) >= 30) {
            showToast('You can order up to 30 of each menu item.');
            return;
        }
        cart[index].quantity = Number(cart[index].quantity || 1) + 1;
    } else if (btn.classList.contains('minus')) {
        if (cart[index].quantity > 1) {
            cart[index].quantity--;
        }
    } else if (btn.classList.contains('delete')) {
        cart.splice(index, 1);
    }
    
    updateCartView();
    openCart();
});

/* Checkout Action */
document.querySelector('.checkout-btn').addEventListener('click', async () => {
    trackConversionEvent('checkout_started', { cartCount: cart.length });
    if (cart.length > 0) {
        if (cart.some(item => !item.productId || !item.merchantId)) {
            showToast('Choose products from a verified live menu to check out.');
            return;
        }
        if (cart.some(item => (item.addons || []).some(addon => !addon?.id))) {
            showToast('A selected add-on is out of date. Remove that item and select it again from the live menu.');
            return;
        }
        const merchantIds = new Set(cart.map(item => item.merchantId));
        if (merchantIds.size !== 1) {
            showToast('Place separate orders for each restaurant.');
            return;
        }
        try {
            const { getCurrentCustomer } = await import('./modules/customer-auth.js');
            const customer = await withAppActivity('Checking your account…', getCurrentCustomer);
            guestCheckoutMode = !customer;
        } catch (error) {
            console.error('Unable to verify the customer session.', error);
            showToast('Sign-in is temporarily unavailable. Please try again.');
            return;
        }

        const quoteItems = cart.map(item => ({
            productId: item.productId,
            quantity: item.quantity,
            addonIds: (item.addons || []).map(addon => addon.id).sort()
        }));
        const quoteRequest = { merchantId: cart[0].merchantId, items: quoteItems, tipAmount: 0 };
        try {
            const { quoteCashOnDeliveryOrder } = await import('./modules/customer-auth.js');
            checkoutOrderQuote = await withAppActivity(
                'Checking current menu and delivery prices…',
                () => quoteCashOnDeliveryOrder(quoteRequest)
            );
            checkoutQuoteFingerprint = JSON.stringify({
                merchantId: quoteRequest.merchantId,
                items: quoteItems
            });
        } catch (error) {
            checkoutOrderQuote = null;
            checkoutQuoteFingerprint = '';
            console.error('Unable to quote the customer order.', error);
            showToast(error.message || 'The current order price could not be confirmed. Please try again.');
            return;
        }

        const checkoutScreen = document.getElementById('checkoutActionScreen');
        const checkoutContent = checkoutScreen.querySelector('.checkout-content');
        const grandTotal = checkoutOrderQuote.subtotal;
        const totalItems = cart.reduce((sum, item) => sum + Number(item.quantity || 1), 0);
        const resName = document.getElementById('resScreenName').textContent || 'Restaurant';

        checkoutContent.innerHTML = '';

        const checkoutIntro = document.createElement('div');
        checkoutIntro.className = 'checkout-intro';
        checkoutIntro.innerHTML = `
            <p class="checkout-step-label">FINAL STEP</p>
            <p>${guestCheckoutMode
                ? 'Guest checkout is available—no account needed. Add your name, phone number, and delivery address.'
                : 'Confirm your delivery details and review the total before placing your order.'}</p>
        `;
        checkoutContent.appendChild(checkoutIntro);

        const orderSection = document.createElement('section');
        orderSection.className = 'checkout-section checkout-order-section';
        const orderHeader = document.createElement('div');
        orderHeader.className = 'checkout-section-header';
        orderHeader.innerHTML = `
            <div>
                <h4>Your order</h4>
                <p class="checkout-section-caption">${totalItems} ${totalItems === 1 ? 'item' : 'items'} · ${escapeHtml(resName)}</p>
            </div>
        `;
        const editCartButton = document.createElement('button');
        editCartButton.className = 'change-btn';
        editCartButton.type = 'button';
        editCartButton.textContent = 'Edit cart';
        editCartButton.addEventListener('click', () => {
            checkoutScreen.classList.remove('active');
            rememberLastScreen('cart');
        });
        orderHeader.appendChild(editCartButton);
        const orderItems = document.createElement('div');
        orderItems.className = 'checkout-order-items';
        cart.forEach((item, index) => {
            const quotedLine = checkoutOrderQuote.lines[index];
            const row = document.createElement('div');
            row.className = 'checkout-order-item';
            const itemInfo = document.createElement('div');
            itemInfo.className = 'checkout-order-item-info';
            const itemName = document.createElement('strong');
            itemName.textContent = `${item.quantity} × ${item.title}`;
            itemInfo.appendChild(itemName);
            if (quotedLine?.addons?.length || item.addons?.length) {
                const addons = document.createElement('p');
                addons.className = 'checkout-item-addons';
                const confirmedAddons = quotedLine?.addons?.length ? quotedLine.addons : item.addons;
                addons.textContent = confirmedAddons.map(addon =>
                    `${addon.name} (+ ${formatCurrency(addon.unitPrice ?? addon.price)})`
                ).join(', ');
                itemInfo.appendChild(addons);
            }
            const linePrice = document.createElement('span');
            linePrice.className = 'checkout-order-item-price';
            linePrice.textContent = formatCurrency(quotedLine?.lineTotal ?? getCartItemTotal(item));
            row.append(itemInfo, linePrice);
            orderItems.appendChild(row);
        });
        orderSection.append(orderHeader, orderItems);
        checkoutContent.appendChild(orderSection);

        // Allergy Section
        const allergySection = document.createElement('button');
        allergySection.className = 'checkout-section checkout-allergy-section';
        allergySection.type = 'button';
        allergySection.id = 'checkoutAllergySection';
        allergySection.innerHTML = `
            <div class="address-details">
                <span class="address-icon">⚠️</span>
                <div style="flex: 1;">
                    <span style="font-weight: bold;">Allergies or special instructions</span>
                    <div id="allergyNotesDisplay" style="font-size: 0.8em; color: #666; margin-top: 4px; white-space: pre-wrap; word-break: break-word; display: none;"></div>
                </div>
                <span class="checkout-edit-hint">Add</span>
            </div>
        `;
        allergySection.addEventListener('click', () => {
            document.getElementById('allergyInput').value = allergyNotes;
            document.getElementById('allergyScreen').classList.add('active');
        });
        checkoutContent.appendChild(allergySection);
        updateAllergyDisplay();

        // Cutlery Section
        const cutlerySection = document.createElement('div');
        cutlerySection.className = 'cutlery-section';
        cutlerySection.innerHTML = `
            <div class="cutlery-header">
                <div class="cutlery-title">
                    <span>🍴</span>
                    <b>Need Cutlery?</b>
                </div>
                <label class="cutlery-switch">
                    <input type="checkbox" id="cutlerySwitch">
                    <span class="slider"></span>
                </label>
            </div>
            <div class="cutlery-description" id="cutleryDescription">
                Help us reduce waste. Request cutlery only if you need it.
            </div>
        `;
        checkoutContent.appendChild(cutlerySection);

        const cutlerySwitch = cutlerySection.querySelector('#cutlerySwitch');
        const cutleryDescription = cutlerySection.querySelector('#cutleryDescription');
        cutlerySwitch.addEventListener('change', () => {
            if (cutlerySwitch.checked) {
                cutleryDescription.textContent = 'Cutlery will be requested from the restaurant for this order.';
            } else {
                cutleryDescription.textContent = 'Help us reduce waste. Request cutlery only if you need it.';
            }
        });

        const addressSection = document.createElement('div');
        addressSection.className = 'checkout-section';
        const currentAddress = document.getElementById('selectedAddressText').textContent || 'Set delivery address';
        addressSection.innerHTML = `
            <div class="checkout-section-header">
                <h4>Delivery Address</h4>
                <button class="change-btn" type="button">Edit</button>
            </div>
            <div class="address-details">
                <span class="address-icon">🏠</span>
                <span class="address-text" style="line-height: 1.4;"></span>
            </div>
            <div class="recipient-details-section" id="checkoutRecipientSection"></div>
            <div class="user-phone-section" id="checkoutUserPhoneSection"></div>
        `;
        addressSection.querySelector('.address-text').textContent = currentAddress;
        addressSection.querySelector('.change-btn').addEventListener('click', () => {
            returnToCheckoutAfterAddressEdit = true;
            checkoutScreen.classList.remove('active');
            openDeliveryLocationPicker();
        });
        checkoutContent.appendChild(addressSection);

        const recipientSection = document.getElementById('checkoutRecipientSection');
        const openRecipientDetails = () => {
            const recipientScreen = document.getElementById('recipientScreen');
            const recipientNameLabel = document.querySelector('label[for="recipientName"]');
            if (recipientNameLabel) {
                recipientNameLabel.textContent = guestCheckoutMode ? 'Your full name' : 'Recipient Name';
            }
            document.getElementById('recipientName').value = recipientDetails.name;
            const phoneParts = (recipientDetails.phone || (guestCheckoutMode ? userPhoneNumber : '')).split(' ');
            if (phoneParts.length > 1) {
                document.getElementById('phonePrefix').value = phoneParts[0];
                document.getElementById('phoneNumber').value = phoneParts.slice(1).join(' ');
            } else {
                document.getElementById('phoneNumber').value = recipientDetails.phone;
            }
            recipientScreen.classList.add('active');
        };
        recipientSection.setAttribute('role', 'button');
        recipientSection.tabIndex = 0;
        recipientSection.addEventListener('click', openRecipientDetails);
        recipientSection.addEventListener('keydown', event => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                openRecipientDetails();
            }
        });
        updateRecipientDisplay();

        const userPhoneSection = document.getElementById('checkoutUserPhoneSection');
        const openUserPhone = () => {
            const userPhoneScreen = document.getElementById('userPhoneScreen');
            const phoneParts = userPhoneNumber.split(' ');
            if (phoneParts.length > 1) {
                document.getElementById('userPhonePrefix').value = phoneParts[0];
                document.getElementById('userPhoneNumberInput').value = phoneParts.slice(1).join(' ');
            } else {
                document.getElementById('userPhoneNumberInput').value = userPhoneNumber;
                document.getElementById('userPhonePrefix').value = '+256';
            }
            userPhoneScreen.classList.add('active');
        };
        userPhoneSection.setAttribute('role', 'button');
        userPhoneSection.tabIndex = 0;
        userPhoneSection.addEventListener('click', openUserPhone);
        userPhoneSection.addEventListener('keydown', event => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                openUserPhone();
            }
        });
        updateUserPhoneDisplay();

        const deliveryOptSection = document.createElement('div');
        deliveryOptSection.className = 'checkout-section';
        deliveryOptSection.innerHTML = `
            <div class="checkout-section-header">
                <h4>Delivery timing</h4>
                <span class="checkout-edit-hint">Standard</span>
            </div>
            <p class="checkout-section-caption">Delivery timing must be confirmed by the restaurant before fulfillment.</p>
        `;
        checkoutContent.appendChild(deliveryOptSection);

        const paymentSection = document.createElement('div');
        paymentSection.className = 'checkout-section';
        paymentSection.id = 'paymentSection';
        paymentSection.innerHTML = `
            <div class="checkout-section-header">
                <h4>Payment Method</h4>
                <button class="change-btn" type="button">Change</button>
            </div>
            <div class="address-details">
                <span class="address-icon">${selectedPaymentMethod.icon}</span>
                <span>${selectedPaymentMethod.text}</span>
            </div>
            <p class="checkout-section-caption">Cash on delivery is the only supported payment method. Pay the confirmed amount on delivery.</p>
        `;
        paymentSection.querySelector('.change-btn').addEventListener('click', () => {
            const currentPayment = selectedPaymentMethod.value;
            const radioToCheck = document.querySelector(`#paymentSheet input[value="${currentPayment}"]`);
            if (radioToCheck) {
                radioToCheck.checked = true;
            }
            document.getElementById('paymentOverlay').classList.add('show');
            document.getElementById('paymentSheet').classList.add('show');
        });
        checkoutContent.appendChild(paymentSection);

        // Courier Tip Section
        const tipSection = document.createElement('div');
        tipSection.className = 'checkout-section';
        tipPercentage = 0;
        const summarySection = document.createElement('div');
        summarySection.className = 'checkout-section';

        const updateSummary = () => {
            const subTotal = grandTotal;
            const tipAmount = Math.round(subTotal * (tipPercentage / 100));
            const confirmedTotal = subTotal + checkoutOrderQuote.deliveryFee + tipAmount;
            const minimumOrderMet = checkoutOrderQuote.minimumOrderMet;
            const amountToMinimum = Math.max(0, checkoutOrderQuote.minimumOrder - subTotal);
            summarySection.innerHTML = `
                <div class="checkout-section-header"><h4>Price breakdown</h4></div>
                <div class="checkout-price-row"><span>Items subtotal</span><span>${formatCurrency(subTotal)}</span></div>
                <div class="checkout-price-row"><span>Delivery fee</span><span>${formatCurrency(checkoutOrderQuote.deliveryFee)}</span></div>
                <div class="checkout-price-row"><span>Courier tip (${tipPercentage}%)</span><span>${formatCurrency(tipAmount)}</span></div>
                <div class="checkout-price-row checkout-price-total"><span>Total due on delivery</span><strong>${formatCurrency(confirmedTotal)}</strong></div>
                ${minimumOrderMet ? '' : `<p class="checkout-minimum-order-note">Add ${formatCurrency(amountToMinimum)} more to meet this restaurant's minimum order of ${formatCurrency(checkoutOrderQuote.minimumOrder)}.</p>`}
                <p class="checkout-section-caption">Prices are confirmed by the restaurant's live menu. The server rechecks the total when you place the order.</p>
            `;
            const placeButton = document.getElementById('placeOrderBtn');
            placeButton.disabled = !minimumOrderMet;
            placeButton.textContent = minimumOrderMet ? 'Place order' : 'Minimum order not met';
        };
        
        const tipHeader = document.createElement('div');
        tipHeader.className = 'checkout-section-header';
        tipHeader.style.marginBottom = '5px';
        tipHeader.innerHTML = `
            <div style="display:flex; align-items:center; gap:10px;">
                <span style="font-size:1.5em;">🤲</span>
                <h4>Courier tip</h4>
            </div>
        `;
        
        const tipSubtitle = document.createElement('div');
        tipSubtitle.style.cssText = 'font-size: 0.85em; color: #666; margin-bottom: 15px;';
        tipSubtitle.textContent = 'Optional. Your full tip goes to the courier.';

        const tipOptionsContainer = document.createElement('div');
        tipOptionsContainer.className = 'checkout-tip-options';
        
        [0, 5, 10, 15].forEach(amount => {
            const el = document.createElement('button');
            el.className = 'tip-option';
            el.type = 'button';
            if (amount === 0) el.classList.add('selected');
            el.textContent = amount === 0 ? 'No tip' : `${amount}%`;
            el.setAttribute('aria-pressed', amount === 0 ? 'true' : 'false');
            el.addEventListener('click', () => {
                tipOptionsContainer.querySelectorAll('.tip-option').forEach(opt => {
                    opt.classList.remove('selected');
                    opt.setAttribute('aria-pressed', 'false');
                });
                el.classList.add('selected');
                el.setAttribute('aria-pressed', 'true');
                tipPercentage = amount;
                updateSummary();
            });
            tipOptionsContainer.appendChild(el);
        });

        tipSection.append(tipHeader, tipSubtitle, tipOptionsContainer);
        checkoutContent.appendChild(tipSection);

        updateSummary();
        checkoutContent.appendChild(summarySection);

        checkoutScreen.classList.add('active');
        rememberLastScreen('cart');
    }
});

if (viewCartBtn) {
    viewCartBtn.addEventListener('click', openCart);
}

if (cartBackBtn) {
    cartBackBtn.addEventListener('click', () => {
        cartScreen.classList.remove('active');
        rememberLastScreen('home');
    });
}

const placeOrderBtn = document.getElementById('placeOrderBtn');
function showOrderConfirmation(order, contactPhone) {
    document.getElementById('orderConfirmationReference').textContent = order.id;
    const breakdown = document.getElementById('orderConfirmationBreakdown');
    breakdown.replaceChildren();
    [
        ['Items subtotal', order.subtotal],
        ['Delivery fee', order.deliveryFee],
        ['Courier tip', order.tipAmount || 0],
        ['Total due on delivery', order.total]
    ].forEach(([label, amount], index) => {
        const row = document.createElement('div');
        row.className = index === 3 ? 'order-confirmation-total' : '';
        const name = document.createElement('span');
        name.textContent = label;
        const value = document.createElement('strong');
        value.textContent = formatMerchantCurrency(amount);
        row.append(name, value);
        breakdown.appendChild(row);
    });
    const supportLink = document.getElementById('orderConfirmationSupportLink');
    supportLink.href = `https://wa.me/971562889428?text=${encodeURIComponent(`Please help me with Ingofood order ${order.id}.`)}`;
    pendingOrderRecoveryPhone = contactPhone;
    document.getElementById('phoneRecoveryNumber').value = contactPhone;
    document.getElementById('orderConfirmationScreen').classList.add('active');
}

if (placeOrderBtn) {
    let orderRequestId = null;
    let orderRequestFingerprint = '';
    placeOrderBtn.addEventListener('click', async () => {
        if (cart.length > 0) {
            if (guestCheckoutMode && !recipientDetails.name.trim()) {
                showToast('Add your name for the delivery.');
                document.getElementById('checkoutRecipientSection')?.click();
                return;
            }
            if (!userPhoneNumber && !recipientDetails.phone) {
                showToast('Add a phone number so the restaurant can contact you.');
                const userPhoneSection = document.getElementById('checkoutUserPhoneSection');
                if (userPhoneSection) userPhoneSection.click();
                return;
            }

            if (cart.some(item => !item.productId || !item.merchantId)) {
                showToast('Choose products from a verified live menu to place an order.');
                return;
            }
            if (cart.some(item => (item.addons || []).some(addon => !addon?.id))) {
                showToast('A selected add-on is out of date. Remove that item and select it again from the live menu.');
                return;
            }
            const merchantIds = new Set(cart.map(item => item.merchantId));
            if (merchantIds.size !== 1) {
                showToast('Place separate orders for each restaurant.');
                return;
            }
            const orderItems = cart.map(item => ({
                productId: item.productId,
                quantity: item.quantity,
                addonIds: (item.addons || []).map(addon => addon.id).sort()
            }));
            const quoteFingerprint = JSON.stringify({
                merchantId: cart[0].merchantId,
                items: orderItems
            });
            if (!checkoutOrderQuote || quoteFingerprint !== checkoutQuoteFingerprint) {
                placeOrderBtn.disabled = true;
                showToast('Your cart changed. Return to checkout to confirm the updated price.');
                return;
            }
            if (!checkoutOrderQuote.minimumOrderMet) {
                showToast('Add more items to meet this restaurant’s minimum order.');
                return;
            }
            const location = getSavedDeliveryLocation();
            const fullAddress = location?.fullAddress || '';
            if (fullAddress.trim().length < 8) {
                showToast('Set a complete delivery address before placing your order.');
                return;
            }
            const contactPhone = userPhoneNumber || recipientDetails.phone;
            const tipAmount = Math.round(checkoutOrderQuote.subtotal * (tipPercentage / 100));
            const expectedTotal = checkoutOrderQuote.subtotal + checkoutOrderQuote.deliveryFee + tipAmount;
            const manualPaymentPhone = document.getElementById('manualPaymentPhone')?.value.trim() || '';
            const manualPaymentReference = document.getElementById('manualPaymentReference')?.value.trim() || '';
            if (['mtn', 'airtel'].includes(selectedPaymentMethod.value) &&
                (!manualPaymentPhone || !manualPaymentReference)) {
                showToast(`Enter the ${selectedPaymentMethod.text} phone number and transaction reference.`);
                placeOrderBtn.disabled = false;
                placeOrderBtn.textContent = 'Place order';
                return;
            }
            const orderInput = {
                merchantId: cart[0].merchantId,
                items: orderItems,
                deliveryAddress: {
                    fullAddress,
                    region: location.region || '',
                    district: location.district || '',
                    town: location.town || '',
                    landmark: location.landmark || ''
                },
                contactPhone,
                recipientName: recipientDetails.name || '',
                notes: allergyNotes || '',
                tipAmount,
                expectedTotal,
                needsCutlery: Boolean(document.getElementById('cutlerySwitch')?.checked),
                paymentMethod: selectedPaymentMethod.value === 'mtn'
                    ? 'mtn_manual'
                    : selectedPaymentMethod.value === 'airtel'
                        ? 'airtel_manual'
                        : 'cash_on_delivery',
                manualPaymentPhone,
                manualPaymentReference
            };
            const fingerprint = JSON.stringify(orderInput);
            if (!orderRequestId || orderRequestFingerprint !== fingerprint) {
                if (!window.crypto?.randomUUID) {
                    showToast('Secure order submission is not supported by this browser.');
                    return;
                }
                orderRequestId = window.crypto.randomUUID();
                orderRequestFingerprint = fingerprint;
            }

            placeOrderBtn.disabled = true;
            placeOrderBtn.textContent = 'Submitting order…';
            const finishActivity = beginAppActivity('Submitting your order…');
            try {
                const { placeCashOnDeliveryOrder } = await import('./modules/customer-auth.js');
                const order = await placeCashOnDeliveryOrder({ ...orderInput, requestId: orderRequestId });
                trackConversionEvent('order_created', {
                    orderId: order.id || '',
                    merchantId: cart[0]?.merchantId || ''
                });
                showOrderConfirmation(order, contactPhone);
                orderRequestId = null;
                orderRequestFingerprint = '';
                cart = [];
                checkoutOrderQuote = null;
                checkoutQuoteFingerprint = '';
                updateCartView();
                document.getElementById('checkoutActionScreen').classList.remove('active');
                rememberLastScreen('orders');
                setTimeout(() => cartScreen.classList.remove('active'), 300);
            } catch (error) {
                console.error('Unable to place the cash-on-delivery order.', error);
                if (error.code === 'functions/failed-precondition' &&
                    String(error.message).includes('menu or delivery fee changed')) {
                    checkoutOrderQuote = null;
                    placeOrderBtn.disabled = true;
                    placeOrderBtn.textContent = 'Return to cart to refresh price';
                    showToast('The price changed. Return to your cart and review a fresh quote before ordering.');
                } else {
                    showToast(error.message || 'The order could not be submitted. Please try again.');
                }
            } finally {
                if (checkoutOrderQuote?.minimumOrderMet) {
                    placeOrderBtn.disabled = false;
                    placeOrderBtn.textContent = 'Place order';
                }
                finishActivity();
            }
        }
    });
}

document.getElementById('continueBrowsingBtn')?.addEventListener('click', () => {
    document.getElementById('orderConfirmationScreen').classList.remove('active');
    rememberLastScreen('home');
});

document.getElementById('viewOrdersAfterOrderBtn')?.addEventListener('click', () => {
    document.getElementById('orderConfirmationScreen').classList.remove('active');
    openCustomerOrders();
});

document.getElementById('secureOrderHistoryBtn')?.addEventListener('click', () => {
    document.getElementById('phoneRecoveryStatus').textContent = '';
    document.getElementById('phoneRecoveryCodeSection').hidden = true;
    document.getElementById('phoneRecoveryViewOrdersBtn').hidden = true;
    document.getElementById('phoneRecoveryNumber').value = pendingOrderRecoveryPhone || userPhoneNumber;
    document.getElementById('phoneRecoveryScreen').dataset.linkCurrentAccount = 'true';
    document.getElementById('phoneRecoveryScreen').classList.add('active');
});

document.getElementById('customerOrderPhoneRecoveryBtn')?.addEventListener('click', () => {
    document.getElementById('phoneRecoveryStatus').textContent = '';
    document.getElementById('phoneRecoveryCodeSection').hidden = true;
    document.getElementById('phoneRecoveryViewOrdersBtn').hidden = true;
    document.getElementById('phoneRecoveryNumber').value = userPhoneNumber;
    document.getElementById('phoneRecoveryScreen').dataset.linkCurrentAccount = 'true';
    document.getElementById('phoneRecoveryScreen').classList.add('active');
});

document.getElementById('loginPhoneOrderRecoveryBtn')?.addEventListener('click', () => {
    document.getElementById('phoneRecoveryStatus').textContent = '';
    document.getElementById('phoneRecoveryCodeSection').hidden = true;
    document.getElementById('phoneRecoveryViewOrdersBtn').hidden = true;
    document.getElementById('phoneRecoveryNumber').value = '';
    document.getElementById('phoneRecoveryScreen').dataset.linkCurrentAccount = 'false';
    document.getElementById('phoneRecoveryScreen').classList.add('active');
});

document.getElementById('phoneRecoveryBackBtn')?.addEventListener('click', async () => {
    try {
        const { cancelCustomerPhoneRecovery } = await import('./modules/customer-auth.js');
        cancelCustomerPhoneRecovery();
    } catch (error) {
        console.error('Unable to clear the phone recovery challenge.', error);
    }
    document.getElementById('phoneRecoveryScreen').classList.remove('active');
});

document.getElementById('sendPhoneRecoveryCodeBtn')?.addEventListener('click', async event => {
    const button = event.currentTarget;
    const status = document.getElementById('phoneRecoveryStatus');
    const phoneNumber = document.getElementById('phoneRecoveryNumber').value;
    button.disabled = true;
    status.textContent = 'Sending verification code…';
    try {
        const { sendCustomerPhoneRecoveryCode } = await import('./modules/customer-auth.js');
        const result = await withAppActivity('Sending a phone verification code…', () =>
            sendCustomerPhoneRecoveryCode(
                phoneNumber,
                document.getElementById('phoneRecoveryScreen').dataset.linkCurrentAccount === 'true'
            )
        );
        if (result.alreadyVerified) {
            status.textContent = 'This phone number is already verified for this account.';
            document.getElementById('phoneRecoveryViewOrdersBtn').hidden = false;
        } else {
            status.textContent = 'Enter the verification code sent by SMS.';
            document.getElementById('phoneRecoveryCodeSection').hidden = false;
            document.getElementById('phoneRecoveryCode').focus();
        }
    } catch (error) {
        console.error('Unable to send the phone recovery code.', error);
        status.textContent = error.message || 'The verification code could not be sent. Please try again.';
    } finally {
        button.disabled = false;
    }
});

document.getElementById('confirmPhoneRecoveryCodeBtn')?.addEventListener('click', async event => {
    const button = event.currentTarget;
    const status = document.getElementById('phoneRecoveryStatus');
    button.disabled = true;
    status.textContent = 'Verifying your phone number…';
    try {
        const { confirmCustomerPhoneRecoveryCode } = await import('./modules/customer-auth.js');
        await withAppActivity('Verifying your phone number…', () =>
            confirmCustomerPhoneRecoveryCode(document.getElementById('phoneRecoveryCode').value)
        );
        status.textContent = 'Phone verified. You can now recover orders made with this number on another device.';
        document.getElementById('phoneRecoveryViewOrdersBtn').hidden = false;
    } catch (error) {
        console.error('Unable to verify the customer phone number.', error);
        status.textContent = error.message || 'The phone number could not be verified. Please try again.';
    } finally {
        button.disabled = false;
    }
});

document.getElementById('phoneRecoveryViewOrdersBtn')?.addEventListener('click', () => {
    document.getElementById('phoneRecoveryScreen').classList.remove('active');
    document.getElementById('orderConfirmationScreen').classList.remove('active');
    document.getElementById('loginScreen').classList.remove('is-visible');
    openCustomerOrders();
});

const allergyScreen = document.getElementById('allergyScreen');
const allergyBackBtn = document.getElementById('allergyBackBtn');
const saveAllergyBtn = document.getElementById('saveAllergyBtn');
const allergyInput = document.getElementById('allergyInput');

function updateAllergyDisplay() {
    const displayEl = document.getElementById('allergyNotesDisplay');
    const allergySection = document.getElementById('checkoutAllergySection');
    if (displayEl && allergySection) {
        const mainTextSpan = allergySection.querySelector('span:not(.address-icon)');
        if (allergyNotes) {
            displayEl.textContent = allergyNotes;
            displayEl.style.display = 'block';
            if(mainTextSpan) mainTextSpan.textContent = 'Allergies / Notes';
        } else {
            displayEl.style.display = 'none';
            if(mainTextSpan) mainTextSpan.textContent = 'Allergies or special instructions';
        }
    }
}

function updateRecipientDisplay() {
    const section = document.getElementById('checkoutRecipientSection');
    if (!section) return;

    if (recipientDetails.name) {
        section.innerHTML = `
            <span class="address-icon">🎁</span>
            <div>
                <h4>${guestCheckoutMode ? 'Delivery for:' : 'Sending to:'} ${escapeHtml(recipientDetails.name)}</h4>
                <p>Courier will contact ${escapeHtml(recipientDetails.phone || userPhoneNumber)}. Tap to edit.</p>
            </div>
        `;
    } else {
        section.innerHTML = `
            <span class="address-icon">🎁</span>
            <div>
                <h4>${guestCheckoutMode ? 'Add your delivery name' : 'Sending to someone else?'}</h4>
                <p>${guestCheckoutMode ? 'The courier needs a name and phone number.' : 'Add their details to help the courier'}</p>
            </div>
        `;
    }
}

function updateUserPhoneDisplay() {
    const section = document.getElementById('checkoutUserPhoneSection');
    if (!section) return;

    if (userPhoneNumber) {
        section.innerHTML = `
            <span class="address-icon">📱</span>
            <div>
                <h4>Your Phone Number</h4>
                <p>${userPhoneNumber}. Tap to edit.</p>
            </div>
        `;
    } else {
        section.innerHTML = `
            <span class="address-icon">📱</span>
            <div>
                <h4>Add your phone number</h4>
                <p>Used for order updates and to contact you about delivery.</p>
            </div>
        `;
    }
}

const recipientScreen = document.getElementById('recipientScreen');
const recipientCloseBtn = document.getElementById('recipientCloseBtn');
const saveRecipientBtn = document.getElementById('saveRecipientBtn');

if (recipientCloseBtn) {
    recipientCloseBtn.addEventListener('click', () => {
        recipientScreen.classList.remove('active');
    });
}

if (saveRecipientBtn) {
    saveRecipientBtn.addEventListener('click', () => {
        const name = document.getElementById('recipientName').value.trim();
        const prefix = document.getElementById('phonePrefix').value.trim();
        const number = document.getElementById('phoneNumber').value.trim();

        if (name && (number || (guestCheckoutMode && userPhoneNumber))) {
            recipientDetails.name = name;
            if (number) recipientDetails.phone = `${prefix} ${number}`;
            showToast("Recipient details saved!");
            updateRecipientDisplay();
            recipientScreen.classList.remove('active');
        } else {
            showToast("Please fill in all fields.");
        }
    });
}

const userPhoneScreen = document.getElementById('userPhoneScreen');
const userPhoneCloseBtn = document.getElementById('userPhoneCloseBtn');
const saveUserPhoneBtn = document.getElementById('saveUserPhoneBtn');

if (userPhoneCloseBtn) {
    userPhoneCloseBtn.addEventListener('click', () => {
        userPhoneScreen.classList.remove('active');
    });
}

if (saveUserPhoneBtn) {
    saveUserPhoneBtn.addEventListener('click', () => {
        const prefix = document.getElementById('userPhonePrefix').value.trim();
        const number = document.getElementById('userPhoneNumberInput').value.trim();

        if (number) {
            userPhoneNumber = `${prefix} ${number}`;
            showToast("Phone number saved!");
            updateUserPhoneDisplay();
            userPhoneScreen.classList.remove('active');
        } else {
            showToast("Please enter a phone number.");
        }
    });
}

if (allergyBackBtn) {
    allergyBackBtn.addEventListener('click', () => {
        allergyScreen.classList.remove('active');
    });
}

if (saveAllergyBtn) {
    saveAllergyBtn.addEventListener('click', () => {
        allergyNotes = allergyInput.value;
        if(allergyNotes) {
            showToast("Allergy information saved!");
        }
        allergyScreen.classList.remove('active');
        updateAllergyDisplay();
    });
}

const checkoutBackBtn = document.getElementById('checkoutBackBtn');
if (checkoutBackBtn) {
    checkoutBackBtn.addEventListener('click', () => {
        document.getElementById('checkoutActionScreen').classList.remove('active');
        rememberLastScreen('cart');
    });
}

const paymentOverlay = document.getElementById('paymentOverlay');
const paymentSheet = document.getElementById('paymentSheet');

function closePaymentSheet() {
    if(paymentOverlay) paymentOverlay.classList.remove('show');
    if(paymentSheet) paymentSheet.classList.remove('show');
}

if (paymentOverlay) {
    paymentOverlay.addEventListener('click', closePaymentSheet);
}

if (paymentSheet) {
    paymentSheet.addEventListener('change', (e) => {
        if (e.target.name === 'paymentMethod') {
            const radio = e.target;
            if (radio.disabled) return;
            selectedPaymentMethod = {
                value: radio.value,
                icon: radio.dataset.icon,
                text: radio.dataset.text
            };
            
            const paymentSection = document.getElementById('paymentSection');
            if (paymentSection) {
                paymentSection.querySelector('.address-icon').innerHTML = selectedPaymentMethod.icon;
                const textSpan = paymentSection.querySelector('.address-details span:last-of-type');
                if (textSpan) textSpan.textContent = selectedPaymentMethod.text;
            }
            const manualDetails = document.getElementById('manualPaymentDetails');
            if (manualDetails) manualDetails.hidden = !['mtn', 'airtel'].includes(radio.value);
            
            setTimeout(closePaymentSheet, 200);
        }
    });
}

/* Favorites Logic */
const favoritesScreen = document.getElementById('favoritesScreen');
const favBackBtn = document.getElementById('favBackBtn');
const profileFavoritesBtn = document.getElementById('profileFavoritesBtn');

function toggleFavorite(resName, btnElement) {
    const liked = !favorites.has(resName);
    if (liked) favorites.add(resName);
    else favorites.delete(resName);
    document.querySelectorAll('.heart-btn[data-store-name]').forEach(button => {
        if (button.dataset.storeName !== resName) return;
        button.classList.toggle('liked', liked);
        button.setAttribute('aria-pressed', String(liked));
        button.setAttribute('aria-label', `${liked ? 'Remove' : 'Add'} ${resName} ${liked ? 'from' : 'to'} favorites`);
        button.classList.remove('heart-pop');
        void button.offsetWidth;
        button.classList.add('heart-pop');
    });
    showToast(liked ? 'Added to favorites' : 'Removed from favorites', liked ? 'success' : 'info');
    // If on favorites screen, refresh list
    if (favoritesScreen.classList.contains('active')) {
        renderFavorites();
    }
}

function renderFavorites() {
    const container = document.getElementById('favoritesContent');
    if (!container) return;
    container.replaceChildren();
    if (favorites.size === 0) {
        const emptyState = document.createElement('p');
        emptyState.className = 'vendor-location-empty';
        emptyState.textContent = 'No favorites saved yet.';
        container.appendChild(emptyState);
        return;
    }
    const liveFavorites = customerCatalogVendors.filter(vendor => favorites.has(vendor.name));
    if (!liveFavorites.length) {
        const emptyState = document.createElement('p');
        emptyState.className = 'vendor-location-empty';
        emptyState.textContent = customerCatalogError
            ? 'The live catalog could not be loaded. Check your connection and try again.'
            : 'Your saved businesses are not currently available in the live catalog.';
        container.appendChild(emptyState);
        return;
    }
    liveFavorites.forEach((vendor, index) =>
        container.appendChild(createCustomerVendorCard(vendor, index))
    );
}

if(profileFavoritesBtn) {
    profileFavoritesBtn.addEventListener('click', () => {
        renderFavorites();
        favoritesScreen.classList.add('active');
        // Close profile overlay/menu if open, to show favorites cleanly? 
        // Profile is a slide-in, favorites is a generic-screen (slide-in). It stacks on top nicely.
    });
}
if(favBackBtn) {
    favBackBtn.addEventListener('click', () => {
        favoritesScreen.classList.remove('active');
    });
}

/* Profile Screen Logic */
const profileScreen = document.getElementById('profileScreen');
const profileBackBtn = document.getElementById('profileBackBtn');

function closeProfile() {
    document.getElementById('sideMenuOverlay').classList.remove('active');
    document.getElementById('profileScreen').classList.remove('active');
    rememberLastScreen('home');
}

async function openProfile() {
    const finishActivity = beginAppActivity('Loading your profile…');
    let customer;
    try {
        const { getCurrentCustomer } = await import('./modules/customer-auth.js');
        customer = await getCurrentCustomer();
    } catch (error) {
        console.error('Unable to check the customer session.', error);
        showToast('Account details are temporarily unavailable.');
        return;
    } finally {
        finishActivity();
    }

    if (customer) await loadAndRenderCustomerProfile(customer);
    else renderCustomerProfile(null, {});

    document.getElementById('profileSignInBtn').hidden = Boolean(customer);
    document.querySelectorAll('#profileScreen [data-auth-sign-out]').forEach(button => {
        button.hidden = !customer;
    });
    
    document.getElementById('sideMenuOverlay').classList.add('active');
    profileScreen.classList.add('active');
    setCustomerBottomNavActive('profile');
    rememberLastScreen('profile');
}

function renderCustomerProfileAvatar(photoURL) {
    const profileImage = document.getElementById('profilePicImage');
    const profilePlaceholder = document.getElementById('profilePicPlaceholder');
    if (profileImage && profilePlaceholder) {
        profileImage.hidden = !photoURL;
        profilePlaceholder.hidden = Boolean(photoURL);
        if (photoURL) profileImage.src = photoURL;
        else profileImage.removeAttribute('src');
    }

    [document.getElementById('catHeaderProfilePhoto'), document.getElementById('resHeaderProfilePhoto')]
        .filter(Boolean)
        .forEach(photo => {
            if (photoURL) {
                photo.src = photoURL;
                photo.closest('button')?.classList.add('has-profile-photo');
            } else {
                photo.removeAttribute('src');
                photo.closest('button')?.classList.remove('has-profile-photo');
            }
        });
}

function renderCustomerProfile(user, savedProfile) {
    const name = user
        ? savedProfile.displayName || user.displayName || user.email?.split('@')[0] || 'Customer'
        : 'Guest User';
    const phone = user
        ? savedProfile.phoneNumber || ''
        : userPhoneNumber || recipientDetails.phone || '';
    document.getElementById('profileNameDisplay').textContent = name;
    document.getElementById('profilePhoneDisplay').textContent = phone || 'No phone set';
    document.getElementById('profilePic')?.setAttribute(
        'aria-label',
        user ? 'Change profile picture' : 'Sign in to add a profile picture'
    );
    if (user) {
        recipientDetails.name = name;
        recipientDetails.phone = phone;
        userPhoneNumber = phone;
    }
    renderCustomerProfileAvatar(savedProfile.photoURL || user?.photoURL || '');
}

async function loadAndRenderCustomerProfile(user) {
    const finishActivity = beginAppActivity('Refreshing your profile details…');
    let savedProfile = {};
    try {
        const { getCustomerProfile } = await import('./modules/customer-auth.js');
        savedProfile = await getCustomerProfile();
    } catch (error) {
        console.error('Unable to load the customer profile.', error);
        showToast('Your profile details could not be refreshed. Please try again.');
    } finally {
        finishActivity();
    }
    renderCustomerProfile(user, savedProfile);
}

function openRider() {
    const screen = document.getElementById('riderScreen');
    screen.classList.add('rider-live-mode', 'active');
    document.body.classList.add('rider-portal-active');
    initializeRiderOperationalWorkspace();
    rememberLastScreen('rider');
}

const riderOperationalState = {
    initialized: false,
    online: false,
    loading: false,
    orders: [],
    locationWatchId: null,
    lastLocationUploadAt: 0
};
let orderSoundAlertsEnabled = false;
let orderSoundAudioContext = null;
const observedNewOrders = new Map();
let riderOfflineSyncing = false;

function updateOrderSoundAlertButtons() {
    document.querySelectorAll('#adminSoundAlerts, #adminOrdersSoundAlerts, #merchantSoundAlerts').forEach(button => {
        button.textContent = `Sound Alerts: ${orderSoundAlertsEnabled ? 'ON' : 'OFF'}`;
        button.setAttribute('aria-pressed', String(orderSoundAlertsEnabled));
    });
}

function playOrderSoundChime() {
    if (!orderSoundAlertsEnabled || !orderSoundAudioContext ||
        orderSoundAudioContext.state !== 'running') return;
    const now = orderSoundAudioContext.currentTime;
    [660, 880].forEach((frequency, index) => {
        const oscillator = orderSoundAudioContext.createOscillator();
        const gain = orderSoundAudioContext.createGain();
        const startAt = now + index * 0.16;
        oscillator.type = 'sine';
        oscillator.frequency.setValueAtTime(frequency, startAt);
        gain.gain.setValueAtTime(0.0001, startAt);
        gain.gain.exponentialRampToValueAtTime(0.12, startAt + 0.025);
        gain.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.14);
        oscillator.connect(gain);
        gain.connect(orderSoundAudioContext.destination);
        oscillator.start(startAt);
        oscillator.stop(startAt + 0.15);
    });
}

function observeNewOrderArrivals(scope, orders) {
    const current = new Set(orders.filter(order => order.status === 'new').map(order => order.id));
    const previous = observedNewOrders.get(scope);
    observedNewOrders.set(scope, current);
    if (previous && [...current].some(orderId => !previous.has(orderId))) playOrderSoundChime();
}

function initializeOrderSoundAlerts() {
    document.querySelectorAll('#adminSoundAlerts, #adminOrdersSoundAlerts, #merchantSoundAlerts').forEach(button => {
        if (button.dataset.bound === 'true') return;
        button.dataset.bound = 'true';
        button.addEventListener('click', async () => {
            if (orderSoundAlertsEnabled) {
                orderSoundAlertsEnabled = false;
            } else {
                const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
                if (!AudioContextConstructor) {
                    showToast('Audio alerts are not supported in this browser.');
                    return;
                }
                try {
                    orderSoundAudioContext ||= new AudioContextConstructor();
                    await orderSoundAudioContext.resume();
                    orderSoundAlertsEnabled = true;
                    playOrderSoundChime();
                } catch (error) {
                    console.error('Unable to enable order sound alerts.', error);
                    showToast('Sound alerts could not be enabled. Check your browser audio settings.');
                }
            }
            updateOrderSoundAlertButtons();
        });
    });
    updateOrderSoundAlertButtons();
}

async function syncRiderStatusQueue() {
    if (riderOfflineSyncing || !navigator.onLine) return;
    riderOfflineSyncing = true;
    try {
        const [{ syncRiderStatusUpdates }, { updateRiderOrderStatus }] = await Promise.all([
            import('./modules/rider-offline-queue.js'),
            import('./modules/customer-auth.js')
        ]);
        const result = await syncRiderStatusUpdates(update =>
            updateRiderOrderStatus(update.orderId, update.status, {
                requestId: update.requestId,
                ...(update.cashAmount === undefined ? {} : { cashAmount: update.cashAmount })
            })
        );
        if (result.synced) {
            const status = document.getElementById('riderOperationalLocationStatus');
            if (status) status.textContent = `Synced ${result.synced} offline delivery update${result.synced === 1 ? '' : 's'}.`;
            showToast(`Synced ${result.synced} offline delivery update${result.synced === 1 ? '' : 's'}.`);
            await refreshRiderOperationalWorkspace();
        }
    } catch (error) {
        console.error('Unable to sync offline rider updates.', error);
        const status = document.getElementById('riderOperationalLocationStatus');
        if (status) status.textContent = `Offline delivery updates are still waiting to sync: ${error.message || 'connection error'}`;
    } finally {
        riderOfflineSyncing = false;
    }
}

function setRiderOperationalTab(tab) {
    const views = {
        active: document.getElementById('riderActivePortalView'),
        tasks: document.getElementById('riderTasksPortalView'),
        wallet: document.getElementById('riderWalletPortalView'),
        profile: document.getElementById('riderProfilePortalView')
    };
    if (!views[tab]) return;
    Object.entries(views).forEach(([name, view]) => {
        view.hidden = name !== tab;
    });
    document.querySelectorAll('#riderPortalNavigation [data-rider-portal-tab]').forEach(button => {
        const active = button.dataset.riderPortalTab === tab;
        button.classList.toggle('active', active);
        if (active) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
    });
    if (tab === 'tasks') renderRiderOperationalTasks(riderOperationalState.orders);
    if (tab === 'active') void refreshRiderOperationalWorkspace();
}

function initializeRiderOperationalWorkspace() {
    const toggle = document.getElementById('riderOperationalAvailabilityToggle');
    const refresh = document.getElementById('riderOperationalRefresh');
    const list = document.getElementById('riderOperationalOrdersList');
    if (!toggle || !refresh || !list) return;

    if (!riderOperationalState.initialized) {
        riderOperationalState.initialized = true;
        toggle.addEventListener('click', toggleRiderOperationalAvailability);
        refresh.addEventListener('click', refreshRiderOperationalWorkspace);
        list.addEventListener('click', handleRiderOperationalOrderAction);
        document.getElementById('riderOperationalServiceArea')?.addEventListener('change', async event => {
            const serviceArea = event.target.value;
            if (!serviceArea) return;
            try {
                const { updateRiderServiceArea } = await import('./modules/customer-auth.js');
                await updateRiderServiceArea(serviceArea);
                showToast(`Saved service area updated to ${serviceArea}.`);
            } catch (error) {
                console.error('Unable to save rider service area.', error);
                showToast(error.message || 'Saved service area could not be changed.');
            }
        });
        document.getElementById('riderPortalNavigation')?.addEventListener('click', event => {
            const button = event.target.closest('[data-rider-portal-tab]');
            if (button) setRiderOperationalTab(button.dataset.riderPortalTab);
        });
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') {
                stopRiderOperationalLocationTracking();
            } else if (riderOperationalState.online) {
                startRiderOperationalLocationTracking();
                void refreshRiderOperationalWorkspace();
                void syncRiderStatusQueue();
            }
        });
        window.addEventListener('online', () => void syncRiderStatusQueue());
        window.setInterval(() => {
            if (document.visibilityState === 'visible' &&
                document.getElementById('riderScreen')?.classList.contains('active')) {
                void refreshRiderOperationalWorkspace();
                void syncRiderStatusQueue();
            }
        }, 12000);
    }

    void loadCustomerDeliveryLocationDirectory()
        .then(() => populateRiderOperationalServiceAreas())
        .catch(error => {
            console.error('Unable to load rider service areas.', error);
            const select = document.getElementById('riderOperationalServiceArea');
            if (select) {
                select.innerHTML = '<option value="">Service areas unavailable</option>';
                select.disabled = true;
            }
        });
    void refreshRiderOperationalWorkspace();
}

function getRiderDeviceLocation() {
    if (!navigator.geolocation) {
        return Promise.reject(new Error('This device does not support location sharing.'));
    }
    return new Promise((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(
            position => resolve({
                latitude: position.coords.latitude,
                longitude: position.coords.longitude
            }),
            error => reject(new Error(error.code === error.PERMISSION_DENIED
                ? 'Allow location access in your browser settings to go online.'
                : 'Your current location could not be determined. Try again outside or near a window.')),
            { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 }
        );
    });
}

function updateRiderOperationalAvailabilityButton() {
    const button = document.getElementById('riderOperationalAvailabilityToggle');
    const label = document.getElementById('riderOperationalAvailability');
    if (!button || !label) return;
    button.setAttribute('aria-pressed', String(riderOperationalState.online));
    button.textContent = riderOperationalState.online ? 'Go offline' : 'Go online';
    label.textContent = riderOperationalState.online ? 'Online' : 'Offline';
}

function populateRiderOperationalServiceAreas(currentArea = '') {
    const select = document.getElementById('riderOperationalServiceArea');
    if (!select) return;
    const areas = getDeliveryLocationHierarchy()
        .flatMap(region => region.districts.flatMap(district =>
            district.towns.map(town => town.name)
        ))
        .filter((name, index, names) => names.indexOf(name) === index)
        .sort((left, right) => left.localeCompare(right));
    if (currentArea && !areas.includes(currentArea)) areas.unshift(currentArea);
    select.innerHTML = '<option value="">Choose saved service area</option>' +
        areas.map(area => `<option value="${escapeHtml(area)}">${escapeHtml(area)}</option>`).join('');
    if (areas.includes(currentArea)) select.value = currentArea;
    select.disabled = areas.length === 0;
}

async function toggleRiderOperationalAvailability() {
    const button = document.getElementById('riderOperationalAvailabilityToggle');
    const status = document.getElementById('riderOperationalLocationStatus');
    if (!button || !status) return;
    button.disabled = true;
    const finishActivity = beginAppActivity(
        riderOperationalState.online ? 'Going offline…' : 'Requesting your location and going online…'
    );
    try {
        const { setRiderAvailability } = await import('./modules/customer-auth.js');
        if (riderOperationalState.online) {
            await setRiderAvailability(false);
            riderOperationalState.online = false;
            stopRiderOperationalLocationTracking();
            status.textContent = 'You are offline. Your device location is no longer being shared.';
        } else {
            let location = null;
            let useSavedArea = false;
            try {
                location = await getRiderDeviceLocation();
            } catch (locationError) {
                useSavedArea = true;
                status.textContent = 'GPS unavailable. Trying your saved service area…';
            }
            await setRiderAvailability(true, location, useSavedArea);
            riderOperationalState.online = true;
            status.textContent = useSavedArea
                ? 'Online using your saved service area. Live GPS is unavailable; live map tracking is disabled.'
                : 'Online with live GPS. Keep this app open and location enabled for nearby dispatch and active tracking.';
            if (location) startRiderOperationalLocationTracking();
        }
        updateRiderOperationalAvailabilityButton();
        await refreshRiderOperationalWorkspace();
    } catch (error) {
        console.error('Unable to change rider availability.', error);
        status.textContent = error.message || 'Rider availability could not be changed.';
        showToast(error.message || 'Rider availability could not be changed.');
    } finally {
        button.disabled = false;
        finishActivity();
    }
}

function startRiderOperationalLocationTracking() {
    if (riderOperationalState.locationWatchId !== null ||
        !riderOperationalState.online || document.visibilityState === 'hidden' ||
        !navigator.geolocation) return;

    riderOperationalState.locationWatchId = navigator.geolocation.watchPosition(
        position => {
            const now = Date.now();
            if (now - riderOperationalState.lastLocationUploadAt < 15000) return;
            riderOperationalState.lastLocationUploadAt = now;
            const location = {
                latitude: position.coords.latitude,
                longitude: position.coords.longitude
            };
            const status = document.getElementById('riderOperationalLocationStatus');
            if (status) status.textContent = 'Online · securely sharing recent device location with dispatch and active customers.';
            import('./modules/customer-auth.js')
                .then(({ updateRiderLocation }) => updateRiderLocation(location))
                .catch(error => {
                    console.error('Unable to update rider location.', error);
                    if (status) status.textContent = error.message || 'Location sharing needs attention.';
                });
        },
        error => {
            console.error('Rider device location tracking failed.', error);
            const status = document.getElementById('riderOperationalLocationStatus');
            if (status) status.textContent = error.code === error.PERMISSION_DENIED
                ? 'Location permission was removed. Re-enable it to receive new assignments.'
                : 'Location is temporarily unavailable; dispatch will treat you as offline until it refreshes.';
        },
        { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 }
    );
}

function stopRiderOperationalLocationTracking() {
    if (riderOperationalState.locationWatchId !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(riderOperationalState.locationWatchId);
        riderOperationalState.locationWatchId = null;
    }
}

async function refreshRiderOperationalWorkspace() {
    const status = document.getElementById('riderOperationalLocationStatus');
    const list = document.getElementById('riderOperationalOrdersList');
    if (!status || !list || riderOperationalState.loading) return;
    riderOperationalState.loading = true;
    const finishActivity = beginAppActivity('Loading your delivery assignments…');
    try {
        const { getRiderOperationalStatus, listRiderOperationalOrders } =
            await import('./modules/customer-auth.js');
        const [riderStatus, orders] = await Promise.all([
            getRiderOperationalStatus(),
            listRiderOperationalOrders()
        ]);
        riderOperationalState.orders = orders;
        renderRiderLiveDashboard(orders, riderStatus);
        riderOperationalState.online = riderStatus.availability === 'online';
        updateRiderOperationalAvailabilityButton();
        populateRiderOperationalServiceAreas(riderStatus.serviceArea);
        if (riderOperationalState.online) {
            if (riderStatus.locationMode === 'savedArea') {
                status.textContent = `Online using saved service area ${riderStatus.serviceArea || ''}. Live GPS tracking is unavailable.`;
            } else {
                status.textContent = 'Online with live GPS · location sharing remains enabled for nearby dispatch and active tracking.';
                startRiderOperationalLocationTracking();
            }
        } else {
            stopRiderOperationalLocationTracking();
            status.textContent = riderStatus.activeOrderId
                ? 'You have an active delivery. Resume location sharing to continue the trip.'
                : 'Go online with live GPS, or choose a saved service area to go online without GPS.';
        }
        renderRiderOperationalOrders(orders);
        if (!document.getElementById('riderTasksPortalView')?.hidden) {
            renderRiderOperationalTasks(orders);
        }
    } catch (error) {
        console.error('Unable to refresh rider operations.', error);
        status.textContent = error.message || 'Rider operations could not be refreshed.';
        list.innerHTML = '<p class="rider-operational-note">Your live deliveries could not be loaded. Refresh when the connection is available.</p>';
    } finally {
        riderOperationalState.loading = false;
        finishActivity();
    }
}

function renderRiderOperationalOrders(orders) {
    const list = document.getElementById('riderOperationalOrdersList');
    if (!list) return;
    if (!orders.length) {
        list.innerHTML = '<p class="admin-live-empty">No delivery offers or active deliveries are assigned to your account.</p>';
        return;
    }
    const statusLabels = {
        offered: 'New offer',
        accepted: 'Accepted',
        arrived: 'Arrived at store',
        'picked-up': 'Picked up',
        'in-transit': 'On the way',
        delivered: 'Delivered',
        cancelled: 'Cancelled'
    };
    list.innerHTML = `<div class="rider-operational-order-list">${orders.map(order => {
        const items = formatOrderItems(order.items);
        const pickupLink = order.merchantAddress
            ? `<a href="https://maps.google.com/?q=${encodeURIComponent(order.merchantAddress)}" target="_blank" rel="noopener noreferrer">Navigate to pickup</a>`
            : '';
        const dropoffLink = order.deliveryAddress
            ? `<a href="https://maps.google.com/?q=${encodeURIComponent(order.deliveryAddress)}" target="_blank" rel="noopener noreferrer">Navigate to customer</a>`
            : '';
        const phone = String(order.contactPhone || '').replace(/[^\d+]/g, '');
        const contactLink = phone ? `<a href="tel:${escapeMerchantText(phone)}">Call customer</a>` : '';
        const expired = order.status === 'offered' &&
            !order.adminForcedAssignment &&
            (!order.riderOfferExpiresAt || Date.parse(order.riderOfferExpiresAt) <= Date.now());
        const actions = order.status === 'offered' && !expired
            ? `<button class="rider-operational-action" type="button" data-rider-live-action="accept" data-order-id="${escapeMerchantText(order.id)}">Accept offer</button><button class="rider-operational-action secondary" type="button" data-rider-live-action="decline" data-order-id="${escapeMerchantText(order.id)}">Decline</button>`
            : order.status === 'accepted'
                ? `<button class="rider-operational-action" type="button" data-rider-live-action="arrived" data-order-id="${escapeMerchantText(order.id)}">Arrived at store</button>`
                : order.status === 'arrived'
                    ? `<button class="rider-operational-action" type="button" data-rider-live-action="picked-up" data-order-id="${escapeMerchantText(order.id)}">Confirm pickup</button>`
                : order.status === 'picked-up'
                    ? `<button class="rider-operational-action" type="button" data-rider-live-action="in-transit" data-order-id="${escapeMerchantText(order.id)}">Start delivery</button>`
                    : order.status === 'in-transit'
                        ? `<button class="rider-operational-action" type="button" data-rider-live-action="delivered" data-order-id="${escapeMerchantText(order.id)}">Mark delivered</button>`
                        : '';
        const offerNote = expired ? '<p>This offer has expired. Dispatch will release it shortly.</p>' : '';
        const queue = getOrderQueueProjection(order.status);
        return `<article class="rider-operational-order-card" data-order-id="${escapeMerchantText(order.id)}">
          <div class="rider-operational-order-heading"><strong>${escapeMerchantText(order.id)} · ${escapeMerchantText(order.merchantName || 'Business')}</strong><span>${escapeMerchantText(statusLabels[order.status] || order.status)}</span></div>
          <p><strong>${escapeMerchantText(queue.queueLabel)}</strong> · ${escapeMerchantText(queue.nextAction)}</p>
          <p><strong>Pickup:</strong> ${escapeMerchantText(order.merchantAddress || 'Pickup address unavailable')}</p>
          ${pickupLink}
          <p><strong>Items:</strong> ${items}</p>
          <p><strong>Customer:</strong> ${escapeMerchantText(order.customerName || 'Customer')} · ${escapeMerchantText(order.deliveryAddress || 'Address unavailable')}</p>
          ${order.deliveryLocationTown || order.deliveryLocationLandmark
            ? `<p><strong>Directory location:</strong> ${escapeMerchantText([order.deliveryLocationLandmark, order.deliveryLocationTown, order.deliveryLocationDistrict, order.deliveryLocationRegion].filter(Boolean).join(', '))}</p>`
            : ''}
          ${dropoffLink}
          ${contactLink}
          ${order.paymentMethod === 'cash_on_delivery' ? `<p><strong>Cash to collect:</strong> ${formatMerchantCurrency(order.total)}</p>` : ''}
          ${order.notes ? `<p><strong>Instructions:</strong> ${escapeMerchantText(order.notes)}</p>` : ''}
          ${offerNote}
          <div class="rider-operational-actions">${actions}</div>
        </article>`;
    }).join('')}</div>`;
}

function renderRiderOperationalTasks(orders) {
    const list = document.getElementById('riderOperationalTasksList');
    if (!list) return;
    const history = orders.filter(order => ['delivered', 'cancelled'].includes(order.status));
    if (!history.length) {
        list.innerHTML = '<p class="rider-portal-empty">No completed or cancelled tasks are available in your server history.</p>';
        return;
    }
    list.innerHTML = `<div class="rider-operational-order-list">${history.map(order => `
      <article class="rider-operational-order-card">
        <div class="rider-operational-order-heading"><strong>${escapeMerchantText(order.id)} · ${escapeMerchantText(order.merchantName || 'Business')}</strong><span>${escapeMerchantText(order.status)}</span></div>
        <p>${formatOrderItems(order.items)}</p>
        <p><strong>Pickup:</strong> ${escapeMerchantText(order.merchantAddress || 'Not recorded')}</p>
        <p><strong>Drop-off:</strong> ${escapeMerchantText(order.deliveryAddress || 'Not recorded')}</p>
        <p>${order.createdAt ? `Created ${escapeMerchantText(new Date(order.createdAt).toLocaleString())}` : 'Order date unavailable'}</p>
      </article>`).join('')}</div>`;
}

async function handleRiderOperationalOrderAction(event) {
    const button = event.target.closest('[data-rider-live-action]');
    if (!button) return;
    const orderId = button.dataset.orderId;
    const action = button.dataset.riderLiveAction;
    if (!orderId) return;
    const order = riderOperationalState.orders.find(record => record.id === orderId);
    let reason = '';
    let cashAmount;
    const requestId = action !== 'accept' && action !== 'decline'
        ? globalThis.crypto?.randomUUID?.()
        : '';
    if (action !== 'accept' && action !== 'decline' && !requestId) {
        showToast('This browser cannot safely identify an offline delivery update.');
        return;
    }
    if (action === 'decline') {
        reason = window.prompt('Why are you declining this delivery offer?')?.trim() || '';
        if (reason.length < 3) {
            showToast('Enter a short reason to decline the offer.');
            return;
        }
    }
    if (action === 'delivered' && order?.paymentMethod === 'cash_on_delivery') {
        cashAmount = order.total;
        if (!Number.isSafeInteger(cashAmount) ||
            !window.confirm(`Confirm the customer received the order and you collected ${formatMerchantCurrency(cashAmount)} in cash?`)) return;
    } else if (action === 'delivered' &&
        !window.confirm('Confirm that this order has been handed to the customer?')) return;

    button.disabled = true;
    const finishActivity = beginAppActivity('Updating your delivery…');
    try {
        const { respondToRiderOffer, updateRiderOrderStatus } =
            await import('./modules/customer-auth.js');
        if (action === 'accept' || action === 'decline') {
            const result = await respondToRiderOffer(orderId, action, reason);
            showToast(result.status === 'expired' ? 'This offer expired and was released.' :
                action === 'accept' ? 'Delivery accepted. Confirm pickup when you have the order.' : 'Offer declined.');
        } else {
            const queuedUpdate = {
                orderId,
                status: action,
                requestId,
                ...(cashAmount === undefined ? {} : { cashAmount })
            };
            if (!navigator.onLine) {
                const { enqueueRiderStatusUpdate } = await import('./modules/rider-offline-queue.js');
                const result = enqueueRiderStatusUpdate(queuedUpdate);
                const status = document.getElementById('riderOperationalLocationStatus');
                if (status) status.textContent = `Update saved on this device and waiting to sync (${result.count} queued).`;
                showToast('Delivery update queued on this device; it is not synced yet.');
                button.disabled = false;
                return;
            }
            try {
                await updateRiderOrderStatus(orderId, action, { requestId, cashAmount });
            } catch (error) {
                if (!['functions/unavailable', 'functions/deadline-exceeded'].includes(error.code) &&
                    !(error instanceof TypeError) && navigator.onLine) throw error;
                const { enqueueRiderStatusUpdate } = await import('./modules/rider-offline-queue.js');
                const result = enqueueRiderStatusUpdate(queuedUpdate);
                const status = document.getElementById('riderOperationalLocationStatus');
                if (status) status.textContent = `Connection lost; update waiting to sync (${result.count} queued).`;
                showToast('Connection lost. Delivery update is queued and will sync when online.');
                button.disabled = false;
                return;
            }
            showToast(action === 'delivered' ? 'Delivery marked complete.' :
                action === 'picked-up' ? 'Pickup confirmed.' : 'Delivery started.');
        }
        await refreshRiderOperationalWorkspace();
    } catch (error) {
        console.error('Unable to update the rider delivery.', error);
        showToast(error.message || 'The delivery could not be updated.');
        button.disabled = false;
    } finally {
        finishActivity();
    }
}

async function renderCustomerOrders() {
    const list = document.getElementById('customerOrdersList');
    if (!list || !document.getElementById('customerOrdersScreen')?.classList.contains('active')) return;
    list.innerHTML = '<div class="rider-empty-state">Loading your orders…</div>';
    let orders;
    try {
        const { listCustomerOrders } = await import('./modules/customer-auth.js');
        orders = await withAppActivity('Loading your order history…', listCustomerOrders);
    } catch (error) {
        console.error('Unable to load customer orders.', error);
        list.innerHTML = '<div class="rider-empty-state">Your orders could not be loaded. Please try again.</div>';
        showToast(error.message || 'Order history is temporarily unavailable.');
        return;
    }

    orders = orders.map(order => ({
        ...order,
        merchant: order.merchantName || 'Restaurant',
        items: order.items.map(item => {
            const addons = item.addons?.length
                ? ` (+ ${item.addons.map(addon => addon.name).join(', ')})`
                : '';
            return `${item.quantity} × ${item.name}${addons}`;
        }).join(', '),
        total: formatMerchantCurrency(order.total),
        deliveryStatus: '',
        createdAt: order.createdAt || ''
    }));
    customerTrackingOrders = orders;
    const activeCount = orders.filter(order => !['delivered', 'cancelled'].includes(order.status)).length;
    document.querySelectorAll('.customer-active-order-count').forEach(orderBadge => {
        orderBadge.textContent = String(activeCount);
        orderBadge.hidden = activeCount === 0;
    });

    if (!orders.length) {
        clearCustomerTrackingMaps();
        list.innerHTML = '<div class="rider-empty-state">You have not placed any orders yet.</div>';
        return;
    }
    const orderSteps = ['new', 'preparing', 'ready', 'accepted', 'picked-up', 'in-transit', 'delivered'];
    clearCustomerTrackingMaps();
    list.innerHTML = orders.map(order => {
        const progressStatus = order.status === 'offered' ? 'ready' : order.status;
        const completedThrough = orderSteps.indexOf(progressStatus);
        const progress = order.status === 'cancelled'
            ? '<span class="complete">Cancelled</span>'
            : orderSteps.map((step, index) =>
                `<span class="${index <= completedThrough ? 'complete' : ''}">${({
                    new: 'Received',
                    preparing: 'Preparing',
                    ready: 'Ready',
                    accepted: 'Rider assigned',
                    'picked-up': 'Picked up',
                    'in-transit': 'On the way',
                    delivered: 'Delivered'
                })[step]}</span>`
            ).join('');
        const queue = getOrderQueueProjection(order.status);
        const status = ({
            new: 'Order received',
            preparing: 'Being prepared',
            ready: 'Ready for rider',
            offered: 'Waiting for rider response',
            accepted: 'Rider accepted',
            'picked-up': 'Picked up',
            'in-transit': 'On the way',
            delivered: 'Delivered',
            cancelled: 'Cancelled'
        }[order.status] || order.status);
        const riderLocation = order.riderLocation
            ? `<p class="customer-rider-location"><a href="https://maps.google.com/?q=${encodeURIComponent(`${order.riderLocation.latitude},${order.riderLocation.longitude}`)}" target="_blank" rel="noopener noreferrer">View rider location</a> · updated ${escapeMerchantText(new Date(order.riderLocation.updatedAt).toLocaleTimeString())}</p>`
            : '';
        return `<article class="customer-order-card" data-order-id="${escapeMerchantText(order.id)}">
          <div class="customer-order-heading"><span>${escapeMerchantText(order.id)} · ${escapeMerchantText(order.merchant || 'Restaurant')}</span><span class="customer-order-status">${escapeMerchantText(status)}</span></div>
          <p><strong>${escapeMerchantText(queue.queueLabel)}</strong> · ${escapeMerchantText(queue.nextAction)}</p>
          <p>${escapeMerchantText(order.items || '')}<br>${escapeMerchantText(order.total || '')}</p>
          ${order.deliveryAddress ? `<p>Delivering to ${escapeMerchantText(order.deliveryAddress)}</p>` : ''}
          ${order.createdAt ? `<p>Placed ${escapeMerchantText(new Date(order.createdAt).toLocaleString())}</p>` : ''}
          ${riderLocation}
          <div class="customer-order-progress">${progress}</div>
        </article>`;
    }).join('');
}

async function openCustomerOrders() {
    setCustomerBottomNavActive('orders');
    const finishActivity = beginAppActivity('Checking your account…');
    try {
        const { getCurrentOrderCustomer } = await import('./modules/customer-auth.js');
        if (!await getCurrentOrderCustomer()) {
            checkoutAfterCustomerLogin = false;
            ordersAfterCustomerLogin = true;
            setSignupMode(false);
            setLoginStatus('Sign in or create an account to see your orders.', 'info');
            document.getElementById('loginScreen').classList.add('is-visible');
            return;
        }
    } catch (error) {
        console.error('Unable to verify the customer session.', error);
        showToast('Sign-in is temporarily unavailable. Please try again.');
        return;
    } finally {
        finishActivity();
    }
    document.getElementById('customerOrdersScreen').classList.add('active');
    rememberLastScreen('orders');
    const customerOrdersScreen = document.getElementById('customerOrdersScreen');
    if (customerOrdersScreen.dataset.polling !== 'true') {
        customerOrdersScreen.dataset.polling = 'true';
        window.setInterval(() => {
            if (customerOrdersScreen.classList.contains('active')) void renderCustomerOrders();
        }, 15000);
    }
    await renderCustomerOrders();
    const notificationOrderId = sessionStorage.getItem('ingofoodNotificationOrderId');
    if (notificationOrderId) {
        highlightNotificationOrder(notificationOrderId);
        sessionStorage.removeItem('ingofoodNotificationOrderId');
    }
}

document.getElementById('customerOrdersBack')?.addEventListener('click', () => {
    document.getElementById('customerOrdersScreen').classList.remove('active');
    rememberLastScreen('home');
});

function openAdmin() {
    document.getElementById('adminScreen').classList.add('active');
    document.body.classList.add('admin-portal-active');
    rememberLastScreen('admin');
    bindAdminDashboard();
    bindAdminOrderManagement();
    bindAdminLiveOperations();
    bindAdminBusinessCatalogManagement();
    bindAdminStaffAccountProvisioning();
    bindAdminVendorManagement();
    void refreshAdminMerchantMenu();
}

function bindAdminLiveOperations() {
    const refreshButton = document.getElementById('adminLiveOperationsRefresh');
    const list = document.getElementById('adminLiveOperationsList');
    if (!refreshButton || !list) return;

    if (refreshButton.dataset.bound !== 'true') {
        refreshButton.dataset.bound = 'true';
        refreshButton.addEventListener('click', refreshAdminLiveOperations);
        list.addEventListener('click', async event => {
            const manualButton = event.target.closest('[data-admin-confirm-payment]');
            if (manualButton) {
                const orderId = manualButton.dataset.adminConfirmPayment;
                const reference = window.prompt('Enter the verified MTN/Airtel transaction reference:');
                if (!reference?.trim()) return;
                manualButton.disabled = true;
                try {
                    const auth = await import('./modules/customer-auth.js');
                    await auth.confirmManualPayment(orderId, 'confirmed', reference.trim());
                    showToast('Manual Mobile Money payment confirmed.');
                    await refreshAdminLiveOperations();
                } catch (error) {
                    manualButton.disabled = false;
                    showToast(error.message || 'Manual payment could not be confirmed.');
                }
                return;
            }
            const button = event.target.closest('[data-admin-dispatch-order]');
            if (!button) {
                const viewButton = event.target.closest('[data-admin-view-order]');
                if (viewButton) void openAdminOrderDetail(viewButton.dataset.adminViewOrder);
                return;
            }
            const orderId = button.dataset.adminDispatchOrder;
            const riderSelect = list.querySelector(`[data-admin-rider-select="${CSS.escape(orderId)}"]`);
            const riderUid = riderSelect?.value;
            if (!riderUid) {
                showToast('Choose an available rider before dispatching.');
                return;
            }

            button.disabled = true;
            const finishActivity = beginAppActivity('Sending the delivery offer…');
            try {
                const { dispatchOrderToRider } = await import('./modules/customer-auth.js');
                await dispatchOrderToRider(orderId, riderUid);
                showToast(`Delivery offer sent for ${orderId}.`);
                await refreshAdminLiveOperations();
            } catch (error) {
                console.error('Unable to dispatch the live order.', error);
                showToast(error.message || 'The delivery offer could not be sent.');
                button.disabled = false;
            } finally {
                finishActivity();
            }
        });
        window.setInterval(() => {
            if (document.getElementById('adminScreen')?.classList.contains('active')) {
                void refreshAdminLiveOperations({ preserveDialog: true });
            }
        }, 15000);
    }

    void refreshAdminLiveOperations();
}

async function refreshAdminLiveOperations({ preserveDialog = false } = {}) {
    const status = document.getElementById('adminLiveOperationsStatus');
    const list = document.getElementById('adminLiveOperationsList');
    const refreshButton = document.getElementById('adminLiveOperationsRefresh');
    const detailDialog = document.getElementById('adminOrderDetailDialog');
    if (preserveDialog && detailDialog?.open) return;
    if (!status || !list || list.dataset.loading === 'true') return;

    list.dataset.loading = 'true';
    if (refreshButton) refreshButton.disabled = true;
    status.textContent = 'Refreshing server-backed order and rider data…';
    try {
        const { listAdminOperationalOrders, listAdminOperationalRiders } =
            await import('./modules/customer-auth.js');
        const [orders, riders] = await Promise.all([
            listAdminOperationalOrders(),
            listAdminOperationalRiders()
        ]);
        observeNewOrderArrivals('admin', orders);
        adminOperationalOrders = orders;
        adminOperationalRiders = riders;
        renderAdminLiveOperations(orders, riders);
        window.renderAdminDashboard?.(orders, riders);
        renderAdminOrderTable();
        const onlineCount = riders.filter(rider =>
            rider.status === 'active' && rider.availability === 'online' && !rider.activeOrderId
        ).length;
        status.textContent = `Live Firebase data · ${orders.length} recent orders · ${onlineCount} available rider${onlineCount === 1 ? '' : 's'}.`;
    } catch (error) {
        console.error('Unable to load admin live operations.', error);
        status.textContent = error.message || 'Live operations could not be loaded.';
        list.replaceChildren();
    } finally {
        list.dataset.loading = 'false';
        if (refreshButton) refreshButton.disabled = false;
    }
}

function renderAdminLiveOperations(orders, riders) {
    const list = document.getElementById('adminLiveOperationsList');
    if (!list) return;
    window.renderAdminDashboard = renderAdminDashboard;
    renderAdminDashboard(orders, riders);
    const activeOrderCount = orders.filter(order =>
        ['new', 'preparing', 'ready', 'offered', 'accepted', 'picked-up', 'in-transit'].includes(order.status)
    ).length;
    const ordersBadge = document.getElementById('adminMobileOrdersBadge');
    if (ordersBadge) {
        ordersBadge.textContent = String(activeOrderCount);
        ordersBadge.hidden = activeOrderCount === 0;
    }
    updateAdminOrdersNavLatest(orders);

    function getKampalaDateKey(value) {
        const date = value ? new Date(value) : new Date();
        if (Number.isNaN(date.getTime())) return '';
        return new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Africa/Kampala',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        }).format(date);
    }

    function getRangeOrders(orders, days) {
        const start = Date.now() - (days * 24 * 60 * 60 * 1000);
        return orders.filter(order => {
            const time = new Date(order.createdAt || 0).getTime();
            return time >= start;
        });
    }

    function formatCompactCurrency(value) {
        return `UGX ${Number(value || 0).toLocaleString('en-UG', { maximumFractionDigits: 0 })}`;
    }

    function renderTrendSvg(svg, values, color, labelFormatter) {
        if (!svg) return;
        const width = 640;
        const height = 220;
        const padding = 22;
        const max = Math.max(...values, 1);
        const points = values.map((value, index) => {
            const x = padding + (index * (width - padding * 2) / Math.max(values.length - 1, 1));
            const y = height - padding - (value / max * (height - padding * 2));
            return [x, y];
        });
        const path = points.map((point, index) => `${index ? 'L' : 'M'}${point[0].toFixed(1)},${point[1].toFixed(1)}`).join(' ');
        const area = `${path} L${points.at(-1)?.[0] || padding},${height - padding} L${points[0]?.[0] || padding},${height - padding} Z`;
        const grid = [0.25, 0.5, 0.75].map(ratio =>
            `<line x1="${padding}" y1="${height - padding - ratio * (height - padding * 2)}" x2="${width - padding}" y2="${height - padding - ratio * (height - padding * 2)}" stroke="#e2e8f0" stroke-width="1"/>`
        ).join('');
        const circles = points.map((point, index) =>
            `<circle cx="${point[0]}" cy="${point[1]}" r="3" fill="${color}"><title>${labelFormatter(values[index], index)}</title></circle>`
        ).join('');
        svg.innerHTML = `<defs><linearGradient id="adminTrendGradient-${color.replace('#','')}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".28"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>${grid}<path d="${area}" fill="url(#adminTrendGradient-${color.replace('#','')})"/><path d="${path}" fill="none" stroke="${color}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>${circles}`;
    }

    function renderAdminDashboard(orders, riders) {
        const range = Number(document.getElementById('adminDashboardRange')?.value || 7);
        const rangeOrders = getRangeOrders(orders, range);
        const delivered = rangeOrders.filter(order => order.status === 'delivered');
        const revenue = delivered.reduce((sum, order) => sum + (Number(order.total) || 0), 0);
        const ready = rangeOrders.filter(order => ['ready', 'offered'].includes(order.status)).length;
        const available = riders.filter(rider =>
            rider.status === 'active' && rider.availability === 'online' && !rider.activeOrderId
        ).length;
        const late = rangeOrders.filter(order =>
            ['new', 'preparing', 'ready', 'offered', 'accepted', 'picked-up', 'in-transit'].includes(order.status) &&
            Date.now() - new Date(order.updatedAt || order.createdAt || 0).getTime() > 30 * 60 * 1000
        ).length;
        const failed = rangeOrders.filter(order => ['cancelled', 'incident', 'failed'].includes(order.status)).length;
        const pendingStores = (adminVendors || []).filter(vendor => vendor.status === 'pending').length;
        const alerts = buildAdminLiveAlerts(orders, riders);

        const set = (id, value) => { const element = document.getElementById(id); if (element) element.textContent = value; };
        set('adminKpiOrders', String(rangeOrders.length));
        set('adminKpiRevenue', formatCompactCurrency(revenue));
        set('adminKpiReady', String(ready));
        set('adminKpiRiders', String(available));
        set('adminKpiLate', String(late));
        set('adminKpiFailed', String(failed));
        set('adminKpiPendingStores', String(pendingStores));
        set('adminKpiAlerts', String(alerts.length));
        set('adminAlertCount', String(alerts.length));
        set('adminKpiOrdersNote', `${range}-day live order count`);
        set('adminKpiRevenueNote', `${delivered.length} delivered order${delivered.length === 1 ? '' : 's'}`);
        set('adminKpiReadyNote', ready ? 'Needs rider assignment' : 'Queue is clear');
        set('adminKpiRidersNote', `${riders.filter(rider => rider.status === 'active' && rider.availability === 'online').length} online`);
        set('adminKpiLateNote', late ? 'Review SLA breaches' : 'No SLA breaches');
        set('adminKpiFailedNote', failed ? 'Review failed records' : 'No failed records');
        set('adminKpiPendingStores', String(pendingStores));
        set('adminKpiAlertsNote', alerts.length ? 'Action required' : 'No critical alerts');
        set('adminDashboardUpdated', `Cloud refreshed ${new Date().toLocaleTimeString('en-UG')} · Kampala time`);

        const days = Array.from({ length: range }, (_, index) => {
            const date = new Date();
            date.setDate(date.getDate() - (range - index - 1));
            return getKampalaDateKey(date);
        });
        const volume = days.map(day => rangeOrders.filter(order => getKampalaDateKey(order.createdAt) === day).length);
        const dailyRevenue = days.map(day => rangeOrders.filter(order =>
            order.status === 'delivered' && getKampalaDateKey(order.createdAt) === day
        ).reduce((sum, order) => sum + (Number(order.total) || 0), 0));
        renderTrendSvg(document.getElementById('adminOrderTrendSvg'), volume, '#2563eb', (value, index) => `${days[index]}: ${value} orders`);
        renderTrendSvg(document.getElementById('adminRevenueTrendSvg'), dailyRevenue, '#059669', (value, index) => `${days[index]}: ${formatCompactCurrency(value)}`);
        set('adminOrderTrendTotal', `${rangeOrders.length} orders`);
        set('adminRevenueTrendTotal', formatCompactCurrency(revenue));

        const statusCounts = {};
        rangeOrders.forEach(order => { statusCounts[order.status || 'unknown'] = (statusCounts[order.status || 'unknown'] || 0) + 1; });
        const colors = ['#2563eb','#059669','#f59e0b','#ef4444','#8b5cf6','#64748b','#0ea5e9'];
        let cursor = 0;
        const segments = Object.entries(statusCounts).map(([status, count], index) => {
            const start = cursor;
            cursor += count / Math.max(rangeOrders.length, 1) * 100;
            return `${colors[index % colors.length]} ${start}% ${cursor}%`;
        });
        const chart = document.getElementById('adminStatusChart');
        if (chart) chart.style.background = rangeOrders.length ? `conic-gradient(${segments.join(',')})` : '#e2e8f0';
        const legend = document.getElementById('adminStatusLegend');
        if (legend) legend.innerHTML = Object.entries(statusCounts).map(([status, count], index) =>
            `<span><i style="background:${colors[index % colors.length]}"></i>${escapeHtml(status)} · ${count}</span>`
        ).join('') || '<span>No orders in range</span>';

        const regionCounts = {};
        rangeOrders.forEach(order => {
            const area = order.deliveryLocationTown || order.deliveryLocationDistrict || order.deliveryLocationRegion || order.deliveryAddress || 'Unknown';
            regionCounts[area] = (regionCounts[area] || 0) + 1;
        });
        const regionEntries = Object.entries(regionCounts).sort((a,b) => b[1]-a[1]).slice(0,6);
        const regionMax = Math.max(...regionEntries.map(entry => entry[1]), 1);
        const regionHost = document.getElementById('adminRegionalMix');
        if (regionHost) regionHost.innerHTML = regionEntries.map(([area,count]) =>
            `<div class="region-item"><span>${escapeHtml(area)}</span><div class="bar-track"><i style="width:${count / regionMax * 100}%"></i></div><strong>${count}</strong></div>`
        ).join('') || '<div class="admin-dashboard-empty">No regional order data.</div>';

        renderAdminLiveAlerts(alerts);
        renderAdminRecentOrders(rangeOrders);
    }

    function buildAdminLiveAlerts(orders, riders) {
        const alerts = [];
        const readyNoRider = orders.filter(order => order.status === 'ready' && !order.riderUid).length;
        if (readyNoRider) alerts.push({ tone:'warning', icon:'!', title:`${readyNoRider} ready order${readyNoRider === 1 ? '' : 's'} need a rider`, detail:'Review the live queue and dispatch an available rider.', section:'orders' });
        const late = orders.filter(order =>
            ['new','preparing','ready','offered','accepted','picked-up','in-transit'].includes(order.status) &&
            Date.now() - new Date(order.updatedAt || order.createdAt || 0).getTime() > 30 * 60 * 1000
        ).length;
        if (late) alerts.push({ tone:'warning', icon:'!', title:`${late} order${late === 1 ? '' : 's'} breached SLA`, detail:'Orders have not moved for more than 30 minutes.', section:'orders' });
        const failed = orders.filter(order => ['cancelled','incident','failed'].includes(order.status)).length;
        if (failed) alerts.push({ tone:'danger', icon:'×', title:`${failed} cancelled / failed order${failed === 1 ? '' : 's'}`, detail:'Review exception records and customer impact.', section:'orders' });
        const pendingRiders = riders.filter(rider => rider.verificationStatus === 'pending').length;
        if (pendingRiders) alerts.push({ tone:'info', icon:'i', title:`${pendingRiders} rider verification${pendingRiders === 1 ? '' : 's'} pending`, detail:'Review KYC and dispatch eligibility.', section:'riders' });
        const pendingStores = (adminVendors || []).filter(vendor => vendor.status === 'pending').length;
        if (pendingStores) alerts.push({ tone:'info', icon:'i', title:`${pendingStores} store approval${pendingStores === 1 ? '' : 's'} pending`, detail:'Review business and catalogue verification.', section:'merchants' });
        return alerts;
    }

    function renderAdminLiveAlerts(alerts) {
        const host = document.getElementById('adminLiveAlerts');
        if (!host) return;
        host.innerHTML = alerts.length ? alerts.map(alert =>
            `<div class="alert-item ${alert.tone}"><div class="alert-icon">${alert.icon}</div><div><strong>${escapeHtml(alert.title)}</strong><p>${escapeHtml(alert.detail)}</p></div><button class="mini-btn admin-alert-action" type="button" data-admin-alert-section="${alert.section}">Review</button></div>`
        ).join('') : '<div class="admin-dashboard-empty">No live alerts. Operations are clear.</div>';
    }

    function renderAdminRecentOrders(orders) {
        const body = document.getElementById('adminTableBody');
        if (!body) return;
        const rows = [...orders].sort((a,b) => new Date(b.createdAt || 0)-new Date(a.createdAt || 0)).slice(0,10);
        body.innerHTML = rows.length ? rows.map(order => {
            const ageMs = Date.now() - new Date(order.createdAt || 0).getTime();
            const age = ageMs < 60*60*1000 ? `${Math.max(0, Math.floor(ageMs/60000))}m` : `${Math.floor(ageMs/3600000)}h`;
            return `<tr><td>${escapeHtml(order.merchantName || order.merchantId || '—')}</td><td>${escapeHtml(order.id)}</td><td>${formatCompactCurrency(order.total)}</td><td><span class="status-badge ${getStatusClass(order.status)}">${escapeHtml(order.status || 'unknown')}</span></td><td>${age}</td></tr>`;
        }).join('') : '<tr><td colspan="5" class="empty-row">No orders in this range.</td></tr>';
    }

    window.exportAdminDashboardCsv = function exportAdminDashboardCsv() {
        const rows = getRangeOrders(adminOperationalOrders, Number(document.getElementById('adminDashboardRange')?.value || 7));
        const csv = [['Order','Merchant','Status','Total','Created','Area'].join(','), ...rows.map(order =>
            [order.id, order.merchantName || order.merchantId || '', order.status || '', order.total || 0, order.createdAt || '', order.deliveryLocationTown || order.deliveryLocationDistrict || order.deliveryAddress || '']
                .map(value => `"${String(value).replace(/"/g,'""')}"`).join(',')
        )].join('\n');
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([csv], { type:'text/csv;charset=utf-8' }));
        link.download = `ingofood-orders-${getKampalaDateKey()}.csv`;
        link.click();
        URL.revokeObjectURL(link.href);
    };
    const sidebarOrdersBadge = document.querySelector('.admin-nav-item[data-section="orders"] .admin-nav-badge');
    if (sidebarOrdersBadge) sidebarOrdersBadge.textContent = String(activeOrderCount);
    const eligibleRiders = riders.filter(rider =>
        rider.status === 'active' && rider.availability === 'online' && !rider.activeOrderId
    );
    if (!orders.length) {
        list.innerHTML = '<p class="admin-live-empty">No server-backed orders have been placed yet.</p>';
        return;
    }

    list.innerHTML = orders.map(order => {
        const offerExpired = order.status === 'offered' &&
            !order.adminForcedAssignment &&
            (!order.riderOfferExpiresAt || Date.parse(order.riderOfferExpiresAt) <= Date.now());
        const canDispatch = order.status === 'ready' || offerExpired;
        const items = formatOrderItems(order.items);
        const needsAdminAction = order.managementMode === 'admin_managed' ||
            (order.status === 'new' && order.createdAt && Date.now() - Date.parse(order.createdAt) > 120000);
        const riderControls = canDispatch
            ? `<div class="admin-live-dispatch-controls">
                <select data-admin-rider-select="${escapeMerchantText(order.id)}" aria-label="Select rider for order ${escapeMerchantText(order.id)}">
                  <option value="">Choose available rider</option>
                  ${eligibleRiders.map(rider => `<option value="${escapeMerchantText(rider.uid)}">${escapeMerchantText(rider.name)} · online</option>`).join('')}
                </select>
                <button class="mini-btn" type="button" data-admin-dispatch-order="${escapeMerchantText(order.id)}" ${eligibleRiders.length ? '' : 'disabled'}>Send rider offer</button>
              </div>`
            : order.status === 'offered'
                ? order.adminForcedAssignment
                    ? '<p>Standby rider assigned by admin; waiting for rider response.</p>'
                    : `<p>Rider offer expires ${escapeMerchantText(new Date(order.riderOfferExpiresAt).toLocaleTimeString())}.</p>`
                : '';
        const queue = getOrderQueueProjection(order.status);
        return `<article class="admin-live-order-card" data-status="${escapeMerchantText(order.status)}">
          <div class="admin-live-order-heading"><strong>${escapeMerchantText(order.id)} · ${escapeMerchantText(order.merchantName || 'Business')}</strong><span>${escapeMerchantText(order.status)}</span></div>
          <span class="admin-action-needed-badge">${escapeMerchantText(queue.queueLabel)} · ${escapeMerchantText(queue.nextAction)}</span>
          ${needsAdminAction ? '<span class="admin-action-needed-badge">Admin action needed</span>' : ''}
          <p>${escapeMerchantText(order.customerName || 'Customer')} · ${escapeMerchantText(order.contactPhone || 'No contact number')}</p>
          <p>${items}</p>
          <p><strong>${formatMerchantCurrency(order.total)}</strong> · ${escapeMerchantText(order.paymentMethod || 'Payment method pending')}</p>
          ${order.paymentStatus === 'pending_manual_confirmation'
              ? `<p>Manual payment: ${escapeMerchantText(order.manualPayment?.reference || 'Reference missing')}<br><button class="mini-btn" type="button" data-admin-confirm-payment="${escapeMerchantText(order.id)}">Confirm payment</button></p>`
              : ''}
          <p>${escapeMerchantText(order.deliveryAddress || 'Delivery address missing')}</p>
          ${order.status === 'offered' && order.riderUid ? `<p>Assigned rider account: ${escapeMerchantText(order.riderUid)}</p>` : ''}
          ${riderControls}
          <button class="mini-btn" type="button" data-admin-view-order="${escapeMerchantText(order.id)}">View / manage</button>
        </article>`;
    }).join('');
    updateAdminOrdersBadge(activeOrderCount);
}

function updateAdminOrdersBadge(count) {
    const badge = document.getElementById('adminMobileOrdersBadge');
    if (badge) {
        badge.textContent = String(count);
        badge.hidden = count === 0;
    }
    const sidebarBadge = document.querySelector('.admin-nav-item[data-section="orders"] .admin-nav-badge');
    if (sidebarBadge) sidebarBadge.textContent = String(count);
}

function updateAdminOrdersNavLatest(orders) {
    const latestOrder = [...orders].sort((a, b) =>
        new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
    )[0];
    const latestNumber = latestOrder?.id ? String(latestOrder.id) : '';
    const sidebarNumber = document.getElementById('adminSidebarLatestOrder');
    const mobileNumber = document.getElementById('adminMobileLatestOrder');
    if (sidebarNumber) sidebarNumber.textContent = latestNumber ? `#${latestNumber}` : '';
    if (mobileNumber) mobileNumber.textContent = latestNumber ? `#${latestNumber}` : '';
}

function renderAdminOrderTable() {
    const body = document.getElementById('adminOrderTableBody');
    if (!body) return;
    const query = (document.getElementById('adminOrderSearch')?.value || '').trim().toLocaleLowerCase();
    const status = document.getElementById('adminOrderFilter')?.value || 'all';
    const payment = document.getElementById('adminOrderPaymentFilter')?.value || 'all';
    const orders = [...adminOperationalOrders].filter(order =>
        (status === 'all' || order.status === status) &&
        (payment === 'all' || order.paymentMethod === payment) &&
        `${order.id} ${order.customerName} ${order.merchantName} ${order.riderUid} ${order.deliveryAddress}`
            .toLocaleLowerCase().includes(query)
    );
    const count = document.getElementById('adminOrderCount');
    if (count) count.textContent = `${orders.length} ${orders.length === 1 ? 'order' : 'orders'}`;
    body.innerHTML = orders.length ? orders.map(order => {
        const rider = adminOperationalRiders.find(item => item.uid === order.riderUid);
        const createdAt = order.createdAt ? new Date(order.createdAt).toLocaleString('en-UG') : '—';
        return `<tr>
          <td><strong>${escapeMerchantText(order.id)}</strong></td>
          <td>${escapeMerchantText(order.customerName || 'Customer')}<small class="admin-table-area">${escapeMerchantText(order.contactPhone || '')}</small></td>
          <td>${escapeMerchantText(order.merchantName || 'Business')}<small class="admin-table-area">${escapeMerchantText(order.managementMode === 'admin_managed' ? 'Admin-managed' : 'Self-serve')}</small></td>
          <td>${escapeMerchantText(rider?.name || (order.riderUid ? 'Assigned' : 'Unassigned'))}</td>
          <td>${formatOrderItems(order.items)}</td>
          <td>${formatMerchantCurrency(order.total)}</td>
          <td>${escapeMerchantText(order.paymentMethod || '—')}</td>
          <td><span class="status-badge ${order.status === 'delivered' ? 'success' : ['cancelled', 'failed'].includes(order.status) ? 'danger' : 'pending'}">${escapeMerchantText(order.status)}</span></td>
          <td>${escapeMerchantText(createdAt)}</td>
          <td class="admin-vendor-actions"><button class="mini-btn" type="button" data-admin-view-order="${escapeMerchantText(order.id)}">View / manage</button></td>
        </tr>`;
    }).join('') : '<tr><td colspan="10" class="empty-state">No live orders match these filters.</td></tr>';
}

function getOrderWhatsAppUrl(phone, order, recipient) {
    let number = String(phone || '').replace(/\D/g, '');
    if (number.startsWith('00')) number = number.slice(2);
    if (number.startsWith('0')) number = `256${number.slice(1)}`;
    if (number.length < 9) return '';
    const items = (Array.isArray(order.items) ? order.items : []).map(item => {
        const addons = Array.isArray(item.addons) && item.addons.length
            ? ` (${item.addons.map(addon => addon.name).join(', ')})`
            : '';
        return `${item.quantity} x ${item.name}${addons}`;
    }).join('\n');
    const map = `https://maps.google.com/?q=${encodeURIComponent(order.deliveryAddress || '')}`;
    const text = [
        `Order ${order.id} · ${recipient}`,
        `Store: ${order.merchantName || 'Business'}`,
        items,
        `Drop-off: ${order.deliveryAddress || 'Address unavailable'}`,
        `Map: ${map}`,
        `Cash on delivery: ${formatMerchantCurrency(order.total)}`
    ].filter(Boolean).join('\n');
    return `https://wa.me/${number}?text=${encodeURIComponent(text)}`;
}

function getAdminOrderOverrideActions(order) {
    const availableActions = {
        new: [['accept', 'Accept order for store'], ['cancelled', 'Cancel order']],
        preparing: order.adminAccepted
            ? [['ready', 'Mark ready for pickup'], ['cancelled', 'Cancel order']]
            : [['accept', 'Accept order for store'], ['ready', 'Mark ready for pickup'], ['cancelled', 'Cancel order']],
        ready: [['cancelled', 'Cancel order']],
        offered: [['cancelled', 'Cancel order']],
        accepted: [['arrived', 'Mark arrived at store']],
        arrived: [['picked-up', 'Mark picked up']],
        'picked-up': [['in-transit', 'Start delivery']],
        'in-transit': [['delivered', 'Mark delivered']]
    };
    return availableActions[order.status] || [];
}

async function openAdminOrderDetail(orderId) {
    let order = adminOperationalOrders.find(item => item.id === orderId);
    const dialog = document.getElementById('adminOrderDetailDialog');
    const content = document.getElementById('adminOrderDetailContent');
    const timeline = document.getElementById('adminOrderActionTimeline');
    if (!dialog || !content || !timeline) return;
    if (!order) {
        try {
            const { listAdminOperationalOrders } = await import('./modules/customer-auth.js');
            adminOperationalOrders = await listAdminOperationalOrders();
            order = adminOperationalOrders.find(item => item.id === orderId);
        } catch (error) {
            console.error('Unable to refresh the order before opening details.', error);
        }
    }
    if (!order) {
        showToast('This order is no longer in live data. Refresh the dashboard and try again.');
        return;
    }
    currentAdminOrder = order;
    const rider = adminOperationalRiders.find(item => item.uid === order.riderUid);
    const isCodDelivery = order.paymentMethod === 'cash_on_delivery' && order.status === 'in-transit';
    const queue = getOrderQueueProjection(order.status);
    const actionButton = ([action, label], className = '') => {
        const codAmount = action === 'delivered' && isCodDelivery ? ` data-cod-amount="${Number(order.total)}"` : '';
        const actionLabel = codAmount ? `Mark delivered &amp; log ${formatMerchantCurrency(order.total)} COD` : label;
        return `<button class="${className || 'mini-btn'}" type="button" data-admin-order-action="${action}"${codAmount}>${actionLabel}</button>`;
    };
    const availableActions = getAdminOrderOverrideActions(order);
    const primaryAction = availableActions.find(([action]) => action !== 'cancelled');
    const secondaryActions = availableActions.filter(([action]) => action !== primaryAction?.[0]);
    const primaryActionHtml = primaryAction
        ? actionButton(primaryAction, 'admin-order-primary-action')
        : '<span class="admin-order-no-primary">No status action is available. Review the order or use a secondary action.</span>';
    const secondaryActionHtml = secondaryActions.map(action =>
        actionButton(action, action[0] === 'cancelled' ? 'admin-order-danger-action' : 'admin-order-secondary-action')
    ).join('');
    const availableRiders = adminOperationalRiders.filter(item =>
        item.status === 'active' && item.dispatchEligible === true && !item.activeOrderId
    );
    const dispatchControls = ['ready', 'offered'].includes(order.status)
        ? `<div class="admin-order-force-assign">
            <label for="adminForceRiderSelect">Assign rider to delivery</label>
            <select id="adminForceRiderSelect"><option value="">${availableRiders.length ? 'Choose verified rider' : 'No verified available riders'}</option>${availableRiders.map(item =>
                `<option value="${escapeMerchantText(item.uid)}">${escapeMerchantText(item.name || item.uid)} · ${escapeMerchantText(item.availability || 'offline')}</option>`
            ).join('')}</select>
            <button class="mini-btn" type="button" data-admin-force-assign="${escapeMerchantText(order.id)}" ${availableRiders.length ? '' : 'disabled'}>Assign rider</button>
          </div>`
        : '';
    const customerWhatsApp = getOrderWhatsAppUrl(order.contactPhone, order, 'Customer');
    const riderWhatsApp = getOrderWhatsAppUrl(rider?.phoneNumber, order, 'Rider');
    const storeWhatsApp = getOrderWhatsAppUrl(order.merchantPhone, order, 'Store');
    const itemSummary = formatOrderItems(order.items);
    const paymentConfirm = order.paymentStatus === 'pending_manual_confirmation'
        ? `<button class="admin-order-secondary-action" type="button" data-admin-confirm-payment="${escapeMerchantText(order.id)}">Confirm manual payment</button>`
        : '';
    content.innerHTML = `
      <div class="admin-order-summary">
        <div><span>Queue phase</span><strong>${escapeMerchantText(queue.queueLabel)}</strong><small>${escapeMerchantText(queue.nextAction)}</small></div>
        <div><span>Current status</span><strong>${escapeMerchantText(order.status)}</strong><small>${escapeMerchantText(order.managementMode === 'admin_managed' ? 'Admin-managed' : 'Self-serve')}</small></div>
        <div><span>Order total</span><strong>${formatMerchantCurrency(order.total)}</strong><small>${escapeMerchantText(order.paymentMethod || 'Payment pending')}</small></div>
      </div>
      <section class="admin-order-action-panel">
        <div class="admin-order-section-heading"><div><span>Next action</span><h3>${escapeMerchantText(primaryAction?.[1] || 'Review order')}</h3></div><small>${escapeMerchantText(queue.nextAction)}</small></div>
        <div class="admin-order-primary-slot">${primaryActionHtml}</div>
        ${secondaryActionHtml || paymentConfirm ? `<div class="admin-order-secondary-actions"><span>Secondary actions</span>${secondaryActionHtml}${paymentConfirm}</div>` : ''}
      </section>
      ${dispatchControls}
      <section class="admin-order-section">
        <div class="admin-order-section-heading"><div><span>Order details</span><h3>Customer and fulfilment</h3></div></div>
        <div class="admin-order-detail-grid">
          <p><strong>Customer</strong><span>${escapeMerchantText(order.customerName || 'Customer')} · ${escapeMerchantText(order.contactPhone || 'No phone')}</span></p>
          <p><strong>Store</strong><span>${escapeMerchantText(order.merchantName || 'Business')}</span></p>
          <p><strong>Rider</strong><span>${escapeMerchantText(rider?.name || 'Unassigned')}</span></p>
          <p><strong>Payment</strong><span>${escapeMerchantText(order.paymentMethod || '—')} · ${escapeMerchantText(order.paymentStatus || 'pending')}</span></p>
          <p><strong>Items</strong><span>${itemSummary || 'No order items recorded'}</span></p>
          <p><strong>Drop-off</strong><span>${escapeMerchantText(order.deliveryAddress || 'Address unavailable')}</span></p>
        </div>
      </section>
      <section class="admin-order-section">
        <div class="admin-order-section-heading"><div><span>Contacts</span><h3>Customer, store and rider</h3></div></div>
        <div class="admin-order-contact-actions">
          ${customerWhatsApp ? `<a class="admin-order-contact-link" href="${escapeMerchantText(customerWhatsApp)}" target="_blank" rel="noopener noreferrer">WhatsApp customer</a>` : '<span class="admin-order-contact-missing">Customer WhatsApp unavailable</span>'}
          ${storeWhatsApp ? `<a class="admin-order-contact-link" href="${escapeMerchantText(storeWhatsApp)}" target="_blank" rel="noopener noreferrer">Send order to store</a>` : '<span class="admin-order-contact-missing">Store WhatsApp unavailable</span>'}
          ${riderWhatsApp ? `<a class="admin-order-contact-link" href="${escapeMerchantText(riderWhatsApp)}" target="_blank" rel="noopener noreferrer">Send job to rider</a>` : '<span class="admin-order-contact-missing">Rider WhatsApp unavailable</span>'}
        </div>
      </section>`;
    document.getElementById('adminOrderDetailTitle').textContent = `Order ${order.id}`;
    timeline.innerHTML = '<p class="empty-state">Loading audit history…</p>';
    if (!dialog.open) dialog.showModal();
    try {
        const { listAdminOrderActionLogs } = await import('./modules/customer-auth.js');
        const actions = await listAdminOrderActionLogs(orderId);
        timeline.innerHTML = actions.length ? actions.map(entry => `
          <article class="admin-order-audit-entry">
            <strong>${escapeMerchantText(entry.action.replaceAll('_', ' '))}</strong>
            <span>${escapeMerchantText(entry.fromStatus)} → ${escapeMerchantText(entry.toStatus)}</span>
            <small>${escapeMerchantText(entry.actorName)} · ${escapeMerchantText(entry.performedByRole)} · ${entry.timestamp ? escapeMerchantText(new Date(entry.timestamp).toLocaleString('en-UG')) : 'Timestamp pending'}</small>
            ${entry.reason ? `<p>${escapeMerchantText(entry.reason)}</p>` : ''}
            ${Number.isSafeInteger(entry.cashAmount) ? `<p>Cash logged: ${formatMerchantCurrency(entry.cashAmount)}</p>` : ''}
          </article>`).join('') : '<p class="empty-state">No recorded order actions yet.</p>';
    } catch (error) {
        console.error('Unable to load the order audit history.', error);
        timeline.innerHTML = `<p class="empty-state">${escapeMerchantText(error.message || 'Order history could not be loaded.')}</p>`;
    }
}

async function handleAdminOrderAction(button) {
    if (!currentAdminOrder) return;
    const action = button.dataset.adminOrderAction;
    if (action === 'cancelled') {
        const reason = window.prompt('Reason for cancelling this order?')?.trim() || '';
        if (reason.length < 3) {
            showToast('Enter a short cancellation reason.');
            return;
        }
        button.disabled = true;
        try {
            const { adminOverrideOrder } = await import('./modules/customer-auth.js');
            await adminOverrideOrder(currentAdminOrder.id, action, { reason });
            showToast('Order cancelled and recorded in the audit history.');
            await refreshAdminLiveOperations();
            await openAdminOrderDetail(currentAdminOrder.id);
        } catch (error) {
            console.error('Unable to apply the admin order override.', error);
            showToast(error.message || 'The order could not be updated.');
            button.disabled = false;
        }
        return;
    }
    if (action === 'delivered' && !window.confirm('Confirm the delivery was completed? The COD amount will be recorded as an administrator attestation.')) return;
    button.disabled = true;
    try {
        const { adminOverrideOrder } = await import('./modules/customer-auth.js');
        const details = button.dataset.codAmount ? { cashAmount: Number(button.dataset.codAmount) } : {};
        await adminOverrideOrder(currentAdminOrder.id, action, details);
        showToast('Order status updated and recorded in the audit history.');
        await refreshAdminLiveOperations();
        await openAdminOrderDetail(currentAdminOrder.id);
    } catch (error) {
        console.error('Unable to apply the admin order override.', error);
        showToast(error.message || 'The order could not be updated.');
        button.disabled = false;
    }
}

function bindAdminOrderManagement() {
    const table = document.getElementById('adminOrderTableBody');
    const dialog = document.getElementById('adminOrderDetailDialog');
    if (table && table.dataset.bound !== 'true') {
        table.dataset.bound = 'true';
        ['adminOrderSearch', 'adminOrderFilter', 'adminOrderPaymentFilter'].forEach(id => {
            const control = document.getElementById(id);
            control?.addEventListener(id === 'adminOrderSearch' ? 'input' : 'change', renderAdminOrderTable);
        });
        table.addEventListener('click', async event => {
            const paymentButton = event.target.closest('[data-admin-confirm-payment]');
            if (paymentButton) {
                const reference = window.prompt('Enter the verified MTN/Airtel transaction reference:');
                if (!reference?.trim()) return;
                try {
                    const auth = await import('./modules/customer-auth.js');
                    await auth.confirmManualPayment(paymentButton.dataset.adminConfirmPayment, 'confirmed', reference.trim());
                    showToast('Manual Mobile Money payment confirmed.');
                    await refreshAdminLiveOperations();
                    renderAdminOrderTable();
                } catch (error) {
                    showToast(error.message || 'Manual payment could not be confirmed.');
                }
                return;
            }
            const button = event.target.closest('[data-admin-view-order]');
            if (button) void openAdminOrderDetail(button.dataset.adminViewOrder);
        });
    }
    if (!dialog || dialog.dataset.bound === 'true') return;
    dialog.dataset.bound = 'true';
    dialog.addEventListener('close', () => {
        void refreshAdminLiveOperations();
    });
    dialog.addEventListener('click', async event => {
        if (event.target.closest('[data-admin-order-close]')) {
            dialog.close();
            return;
        }
        const paymentButton = event.target.closest('[data-admin-confirm-payment]');
        if (paymentButton) {
            const reference = window.prompt('Enter the verified MTN/Airtel transaction reference:');
            if (!reference?.trim()) return;
            paymentButton.disabled = true;
            try {
                const auth = await import('./modules/customer-auth.js');
                await auth.confirmManualPayment(paymentButton.dataset.adminConfirmPayment, 'confirmed', reference.trim());
                showToast('Manual Mobile Money payment confirmed.');
                await refreshAdminLiveOperations();
                await openAdminOrderDetail(paymentButton.dataset.adminConfirmPayment);
            } catch (error) {
                paymentButton.disabled = false;
                showToast(error.message || 'Manual payment could not be confirmed.');
            }
            return;
        }
        const actionButton = event.target.closest('[data-admin-order-action]');
        if (actionButton) {
            await handleAdminOrderAction(actionButton);
            return;
        }
        const assignButton = event.target.closest('[data-admin-force-assign]');
        if (!assignButton || !currentAdminOrder) return;
        const riderUid = dialog.querySelector('#adminForceRiderSelect')?.value;
        if (!riderUid) {
            showToast('Choose a rider before assigning this order.');
            return;
        }
        assignButton.disabled = true;
        try {
            const { dispatchOrderToRider } = await import('./modules/customer-auth.js');
            await dispatchOrderToRider(currentAdminOrder.id, riderUid, { allowOffline: true });
            showToast('The rider assignment was recorded.');
            await refreshAdminLiveOperations();
            await openAdminOrderDetail(currentAdminOrder.id);
        } catch (error) {
            console.error('Unable to force-assign the order.', error);
            showToast(error.message || 'The rider could not be assigned.');
            assignButton.disabled = false;
        }
    });
}

document.getElementById('adminBackBtn')?.addEventListener('click', () => {
    document.getElementById('adminScreen').classList.remove('active');
    document.body.classList.remove('admin-portal-active');
    document.body.dataset.adminDashboardBound = 'false';
    if (getSavedDeliveryLocation()) {
        showDeliveryHome();
        rememberLastScreen('newHome');
    } else {
        showDeliveryLanding();
        rememberLastScreen('home');
    }
});

const marketplaceOfferSeed = [];
function loadMarketplaceOffers() { return []; }
let marketplaceOffers = [];
let adminMarketplaceMap = null;
let adminMarketplaceCluster = null;
let adminMarketplaceMapControlsInitialized = false;
const adminMarketplaceMarkers = new Map();
const adminMarketplaceRouteCache = new Map();
const adminMarketplaceRouteRequests = new Set();

function saveMarketplaceOffers(offers) {
    try {
        localStorage.setItem('kiryaMarketplaceOffers', JSON.stringify(offers));
        marketplaceOffers = offers;
        return true;
    } catch (error) {
        console.error('Unable to save marketplace offers.', error);
        showToast('Marketplace changes could not be saved in this browser.');
        return false;
    }
}

const adminDashboardData = [];
let adminVendors = [];
let adminUsers = [];
let adminVendorProducts = [];
let adminOperationalOrders = [];
let adminOperationalRiders = [];
let currentAdminOrder = null;
let adminCloudCustomers = [];
let adminPromotionRecords = [];
let merchantSpecialHours = [];
let merchantStoreOffers = [];
const adminVendorProductsStorageKey = 'kiryaAdminVendorProducts';
let adminRiderRecordCount = 0;
let adminPayoutRecordCount = 0;
let adminStaffPayoutRequests = [];
let adminOrderRecordCount = 0;
let adminDeliveryRecordCount = 0;

function getAdminVendorProducts() {
    return adminVendorProducts;
}

function saveAdminVendorProducts(products) {
    const shopMenu = products.filter(product => product.source === 'merchant-menu');
    const nextMenu = shopMenu.map(product => ({
        ...(merchantMenuItems.find(item => item.id === product.sourceId) || {}),
        id: product.sourceId,
        name: product.name,
        category: product.category,
        description: product.description,
        price: Number(product.price),
        img: merchantMenuItems.find(item => item.id === product.sourceId)?.img || '🍽',
        image: product.image,
        active: product.active
    }));
    const shopMenuChanged = products.some(product => product.source === 'merchant-menu');
    if (shopMenuChanged) {
        if (!saveMerchantCollections({
            [adminVendorProductsStorageKey]: products,
            kiryaMerchantMenu: nextMenu
        })) return false;
        merchantMenuItems = nextMenu;
        renderMerchantMenuItems();
        updateMerchantMenuCount();
        renderMerchantKioskProducts();
    } else {
        try {
            localStorage.setItem(adminVendorProductsStorageKey, JSON.stringify(products));
        } catch (error) {
            console.error('Unable to save product records.', error);
            showToast('Product changes could not be saved. Check browser storage and try again.');
            return false;
        }
    }
    adminVendorProducts = products;
    const navCount = document.querySelector('.admin-nav-item[data-section="products"] .admin-nav-badge');
    if (navCount) navCount.textContent = String(products.length);
    return true;
}

function renderAdminDemoMetrics() {
    import('./modules/customer-auth.js').then(async auth => {
        try {
            const [ordersResult, ridersResult] = await Promise.all([
                auth.listAdminOperationalOrders(),
                auth.listAdminOperationalRiders()
            ]);
            const orders = Array.isArray(ordersResult?.orders) ? ordersResult.orders : [];
            const riders = Array.isArray(ridersResult?.riders) ? ridersResult.riders : [];
            const deliveredValue = orders
                .filter(order => order.status === 'delivered')
                .reduce((sum, order) => sum + (Number(order.total) || 0), 0);
            const activeAlerts = orders.filter(order =>
                ['cancelled', 'incident', 'failed'].includes(order.status)
            ).length;
            const metricValues = {
                revenue: formatMerchantCurrency(deliveredValue),
                riders: String(riders.filter(rider => rider.availability === 'online').length),
                orders: String(orders.length),
                alerts: String(activeAlerts)
            };
            Object.entries(metricValues).forEach(([key, value]) => {
                const metric = document.querySelector(`[data-metric="${key}"]`);
                if (metric) metric.textContent = value;
            });
        } catch (error) {
            ['revenue', 'riders', 'orders', 'alerts'].forEach(key => {
                const metric = document.querySelector(`[data-metric="${key}"]`);
                if (metric) metric.textContent = 'Unavailable';
            });
        }
    });
}

const adminLocationSectionConfig = [
    { type: 'region', section: 'locationRegions', icon: '🗺️', label: 'Regions', parentType: null },
    { type: 'district', section: 'locationDistricts', icon: '🏘️', label: 'Districts', parentType: 'region' },
    { type: 'town', section: 'locationTowns', icon: '🏙️', label: 'Towns', parentType: 'district' },
    { type: 'city', section: 'locationCities', icon: '🌆', label: 'Cities', parentType: 'district' },
    { type: 'landmark', section: 'locationLandmarks', icon: '📍', label: 'Landmarks', parentType: 'townOrCity' }
];

const adminNavConfig = [
    { group: 'Overview', section: 'overview', icon: '◉', label: 'Dashboard', count: () => null },
    { group: 'Management', section: 'orders', icon: '▤', label: 'Orders', count: () => null },
    { group: 'Management', section: 'merchants', icon: '🏪', label: 'Stores', count: () => adminVendors.length },
    { group: 'Management', section: 'riders', icon: '🛵', label: 'Riders', count: () => adminRiderRecordCount },
    { group: 'Management', section: 'products', icon: '☷', label: 'Store menu items', count: () => getAdminVendorProducts().length },
    { group: 'Management', section: 'globalMenu', icon: '📋', label: 'Global menu catalog', count: () => globalMenuItems.filter(item => item.active).length },
    { group: 'Management', section: 'users', icon: '👥', label: 'Staff accounts', count: () => null },
    { group: 'Catalog & locations', section: 'categories', icon: '🏪', label: 'Store categories', count: () => adminCategories.filter(category => category.kind === 'business' && category.active).length },
    { group: 'Catalog & locations', section: 'menuCategories', icon: '🍽️', label: 'Menu & cuisine categories', count: () => adminCategories.filter(category => category.kind === 'cuisine' && category.active).length },
    ...adminLocationSectionConfig.map(({ type, section, icon, label }) => ({
        group: 'Catalog & locations',
        section,
        icon,
        label,
        count: () => adminDeliveryLocationNodes.filter(node => node.type === type && node.active).length
    })),
    { group: 'Operations', section: 'deliveries', icon: '🚚', label: 'Deliveries', count: () => null },
    { group: 'Operations', section: 'payouts', icon: '＄', label: 'Finance & payouts', count: () => null },
    { group: 'Operations', section: 'promotions', icon: '🏷️', label: 'Promotions', count: () => null },
    { group: 'Administration', section: 'settings', icon: '⚙', label: 'Settings', count: () => null }
];

function escapeHtml(value) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function labelResponsiveTable(table) {
    const headerCells = Array.from(table.tHead?.rows[0]?.cells || []);
    if (!headerCells.length) return;
    table.querySelectorAll('tbody tr').forEach(row => {
        Array.from(row.cells).forEach((cell, index) => {
            if (cell.colSpan > 1) return;
            const label = headerCells[index]?.textContent.trim();
            if (label) cell.dataset.label = label;
        });
    });
}

const tablePaginationStates = new WeakMap();
let tablePaginationRefreshQueued = false;
const processingTables = new WeakSet();

function enhanceTablePagination(table) {
    if (!(table instanceof HTMLTableElement)) return;
    if (processingTables.has(table)) return;
    const tbody = table.tBodies[0];
    if (!tbody) return;
    processingTables.add(table);
    try {

    let sourceRows = Array.from(tbody.rows).filter(row =>
        Array.from(row.cells).every(cell => cell.colSpan === 1)
    );
    sourceRows.forEach(row => {
        if (row.cells[0]?.dataset.tableRowNumber === 'true') row.cells[0].remove();
    });

    if (!sourceRows.length) {
        const numberHeader = table.tHead?.rows[0]?.cells[0];
        if (numberHeader?.dataset.tableNumberHeader === 'true') numberHeader.remove();
        table.closest('.table-wrap')?.querySelector(':scope > .table-pagination')?.remove();
        return;
    }

    const signature = sourceRows.map(row => row.innerHTML).join('|');
    let state = tablePaginationStates.get(table);
    if (!state || state.signature !== signature) {
        state = { signature, page: 1, pageSize: 10 };
        tablePaginationStates.set(table, state);
    }

    const headerRow = table.tHead?.rows[0];
    if (headerRow && headerRow.cells[0]?.dataset.tableNumberHeader !== 'true') {
        const numberHeader = document.createElement('th');
        numberHeader.dataset.tableNumberHeader = 'true';
        numberHeader.scope = 'col';
        numberHeader.textContent = '#';
        numberHeader.className = 'table-row-number';
        headerRow.insertBefore(numberHeader, headerRow.cells[0] || null);
    }

    const pageCount = Math.max(1, Math.ceil(sourceRows.length / state.pageSize));
    state.page = Math.min(Math.max(1, state.page), pageCount);
    const start = (state.page - 1) * state.pageSize;
    const end = Math.min(start + state.pageSize, sourceRows.length);

    sourceRows.forEach((row, index) => {
        if (row.cells[0]?.dataset.tableRowNumber === 'true') row.cells[0].remove();
        row.hidden = index < start || index >= end;
        if (!row.hidden) {
            const numberCell = document.createElement('td');
            numberCell.dataset.tableRowNumber = 'true';
            numberCell.className = 'table-row-number';
            numberCell.textContent = String(index + 1);
            row.insertBefore(numberCell, row.cells[0] || null);
        }
    });
    labelResponsiveTable(table);

    const container = table.closest('.table-wrap') || table.parentElement;
    if (!container) return;
    container.querySelector(':scope > .table-pagination')?.remove();

    const pagination = document.createElement('div');
    pagination.className = 'table-pagination';
    const summary = document.createElement('span');
    summary.className = 'table-pagination-summary';
    summary.textContent = `Showing ${start + 1}-${end} of ${sourceRows.length}`;

    const sizeLabel = document.createElement('label');
    sizeLabel.className = 'table-pagination-size';
    sizeLabel.append(document.createTextNode('Browse'));
    const sizeSelect = document.createElement('select');
    sizeSelect.setAttribute('aria-label', 'Rows per page');
    [10, 25, 50, 100].forEach(size => {
        const option = new Option(`${size} per page`, String(size));
        option.selected = size === state.pageSize;
        sizeSelect.appendChild(option);
    });
    sizeLabel.appendChild(sizeSelect);

    const controls = document.createElement('div');
    controls.className = 'table-pagination-controls';
    const previous = document.createElement('button');
    previous.type = 'button';
    previous.className = 'mini-btn';
    previous.textContent = 'Previous';
    previous.disabled = state.page <= 1;
    previous.addEventListener('click', () => {
        state.page -= 1;
        enhanceTablePagination(table);
    });
    const page = document.createElement('span');
    page.className = 'table-pagination-page';
    page.textContent = `Page ${state.page} of ${pageCount}`;
    const next = document.createElement('button');
    next.type = 'button';
    next.className = 'mini-btn';
    next.textContent = 'Next';
    next.disabled = state.page >= pageCount;
    next.addEventListener('click', () => {
        state.page += 1;
        enhanceTablePagination(table);
    });
    controls.append(previous, page, next);

    sizeSelect.addEventListener('change', () => {
        state.pageSize = Number(sizeSelect.value);
        state.page = 1;
        enhanceTablePagination(table);
    });
    pagination.append(summary, sizeLabel, controls);
    container.appendChild(pagination);
    } finally {
        processingTables.delete(table);
    }
}

function observeResponsiveTables() {
    const selector = '.admin-table, .merchant-record-table';
    document.querySelectorAll(selector).forEach(table => {
        labelResponsiveTable(table);
        enhanceTablePagination(table);
    });
    const observer = new MutationObserver(records => {
        const tables = new Set();
        records.forEach(record => {
            if (record.target instanceof Element &&
                record.target.closest('.table-pagination')) return;
            const table = record.target.closest?.(selector);
            if (table) tables.add(table);
            record.addedNodes.forEach(node => {
                if (!(node instanceof Element)) return;
                if (node.closest?.('.table-pagination')) return;
                if (node.matches(selector)) tables.add(node);
                node.querySelectorAll(selector).forEach(nestedTable => tables.add(nestedTable));
            });
        });
        if (!tables.size || tablePaginationRefreshQueued) return;
        tablePaginationRefreshQueued = true;
        requestAnimationFrame(() => {
            tablePaginationRefreshQueued = false;
            tables.forEach(table => {
                if (!table.isConnected) return;
                labelResponsiveTable(table);
                enhanceTablePagination(table);
            });
        });
    });
    observer.observe(document.body, { childList: true, subtree: true });
}

observeResponsiveTables();

function getStatusClass(status) {
    if (status === 'Cleared' || status === 'Verified' || status === 'Active') return 'success';
    if (status === 'Pending' || status === 'pending' || status === 'delivered') return status === 'delivered' ? 'success' : 'pending';
    return 'danger';
}

function renderAdminTable() {
    const tableBody = document.getElementById('adminTableBody');
    if (!tableBody) return;

    const rows = [...adminOperationalOrders].sort((a, b) =>
        new Date(b.createdAt || 0) - new Date(a.createdAt || 0)
    ).slice(0, 25);

    if (!rows.length) {
        tableBody.innerHTML = `
            <tr>
                <td colspan="5" class="empty-row">No live orders are available.</td>
            </tr>
        `;
        return;
    }

    tableBody.innerHTML = rows.map((row) => `
        <tr>
            <td>${escapeHtml(row.merchantName || row.merchantId || '—')}</td>
            <td>${escapeHtml(row.id)}</td>
            <td>${formatCompactCurrency(row.total)}</td>
            <td><span class="status-badge ${getStatusClass(row.status)}">${escapeHtml(row.status)}</span></td>
            <td>${row.createdAt ? new Date(row.createdAt).toLocaleString('en-UG') : '—'}</td>
        </tr>
    `).join('');
}

function renderAdminDeliveries() {
    const tableBody = document.getElementById('adminDeliveryTableBody');
    const count = document.getElementById('adminDeliveryCount');
    if (!tableBody || !count) return;
    const search = (document.getElementById('adminDeliverySearch')?.value || '').trim().toLocaleLowerCase();
    const statusFilter = document.getElementById('adminDeliveryFilter')?.value || 'all';
    const deliveries = merchantDeliveries.filter(delivery =>
        (statusFilter === 'all' || delivery.status === statusFilter) &&
        `${delivery.order} ${delivery.itemTitle || ''} ${delivery.driver} ${delivery.customer} ${delivery.address}`
            .toLocaleLowerCase().includes(search)
    );
    count.textContent = `${deliveries.length} ${deliveries.length === 1 ? 'delivery' : 'deliveries'}`;
    adminDeliveryRecordCount = merchantDeliveries.length;
    const navCount = document.querySelector('.admin-nav-item[data-section="deliveries"] .admin-nav-badge');
    if (navCount) navCount.textContent = String(merchantDeliveries.length);
    tableBody.innerHTML = deliveries.length ? deliveries.map(delivery => {
        const nextStatuses = merchantDeliveryTransitions[delivery.status] || [];
        return `<tr>
            <td><strong>${escapeHtml(delivery.itemTitle || delivery.order)}</strong><small class="admin-table-area">${escapeHtml(delivery.order)}${delivery.marketplace ? ' · Marketplace' : ''}</small></td>
            <td>${escapeHtml(delivery.driver || 'Unassigned')}</td>
            <td>${escapeHtml(delivery.customer || '—')}<small class="admin-table-area">${escapeHtml(delivery.address || '—')}</small></td>
            <td><span class="status-badge ${delivery.status === 'delivered' ? 'success' : ['failed', 'cancelled', 'declined'].includes(delivery.status) ? 'danger' : 'pending'}">${escapeHtml(merchantDeliveryStatusLabels[delivery.status] || delivery.status)}</span></td>
            <td>${delivery.marketplace ? formatMerchantCurrency(delivery.commissionAmount || 0) : '—'}</td>
            <td class="admin-vendor-actions">
                ${nextStatuses.length ? `<select aria-label="Next status for ${escapeHtml(delivery.order)}" data-delivery-status="${escapeHtml(delivery.id)}"><option value="">Update status</option>${nextStatuses.map(status => `<option value="${escapeHtml(status)}">${escapeHtml(merchantDeliveryStatusLabels[status] || status)}</option>`).join('')}</select><button class="mini-btn" type="button" data-delivery-save="${escapeHtml(delivery.id)}">Save</button>` : '<span class="merchant-muted">Final status</span>'}
                <button class="mini-btn danger" type="button" data-delivery-delete="${escapeHtml(delivery.id)}" ${merchantActiveDeliveryStatuses.includes(delivery.status) ? 'disabled title="Active deliveries cannot be removed"' : ''}>Delete</button>
            </td>
        </tr>`;
    }).join('') : '<tr><td colspan="6" class="empty-state">No deliveries match this search.</td></tr>';
}

function bindAdminDeliveryManagement() {
    const tableBody = document.getElementById('adminDeliveryTableBody');
    if (!tableBody || tableBody.dataset.bound === 'true') return;
    tableBody.dataset.bound = 'true';
    document.getElementById('adminDeliverySearch').addEventListener('input', renderAdminDeliveries);
    document.getElementById('adminDeliveryFilter').addEventListener('change', renderAdminDeliveries);
    tableBody.addEventListener('click', event => {
        const button = event.target.closest('button');
        if (!button) return;
        const id = button.dataset.deliverySave || button.dataset.deliveryDelete;
        const delivery = merchantDeliveries.find(record => String(record.id) === id);
        if (!delivery) return;
        if (button.dataset.deliverySave) {
            const nextStatus = tableBody.querySelector(`[data-delivery-status="${CSS.escape(id)}"]`)?.value;
            if (!nextStatus || !merchantDeliveryTransitions[delivery.status]?.includes(nextStatus)) {
                showToast('Choose a valid next status for this delivery.');
                return;
            }
            const now = new Date().toISOString();
            const updated = {
                ...delivery,
                status: nextStatus,
                updatedAt: now,
                statusHistory: [...(delivery.statusHistory || []), { status: nextStatus, at: now, actor: 'Platform admin' }]
            };
            const nextDeliveries = merchantDeliveries.map(record =>
                String(record.id) === id ? updated : record
            );
            const collections = { kiryaMerchantDeliveries: nextDeliveries };
            if (delivery.marketplace) {
                collections.kiryaMarketplaceOffers = marketplaceOffers.map(offer => String(offer.id) === String(delivery.marketplaceOfferId)
                    ? {
                        ...offer,
                        status: nextStatus === 'delivered' ? 'delivered' : offer.status,
                        statusHistory: [...(offer.statusHistory || []), { status: nextStatus, at: now, actor: 'Platform admin' }]
                    }
                    : offer
                );
            } else if (nextStatus === 'delivered') {
                const order = merchantActiveOrders.find(record => record.id === delivery.order);
                if (order) {
                    const deliveredOrder = {
                        ...order,
                        status: 'Delivered',
                        statusColor: '#019E81',
                        date: `Today, ${order.received || new Date(now).toLocaleTimeString('en-UG', { hour: 'numeric', minute: '2-digit' })}`,
                        deliveredAt: now,
                        statusHistory: [...(order.statusHistory || []), {
                            status: 'Delivered',
                            at: now,
                            actor: 'Platform admin'
                        }]
                    };
                    collections.kiryaMerchantActiveOrders = merchantActiveOrders.filter(record => record.id !== order.id);
                    collections.kiryaMerchantPastOrders = [deliveredOrder, ...dummyPastOrders];
                }
            }
            if (!saveMerchantCollections(collections)) return;
            if (collections.kiryaMarketplaceOffers) marketplaceOffers = collections.kiryaMarketplaceOffers;
            merchantDeliveries = nextDeliveries;
            if (collections.kiryaMerchantActiveOrders) merchantActiveOrders = collections.kiryaMerchantActiveOrders;
            if (collections.kiryaMerchantPastOrders) dummyPastOrders = collections.kiryaMerchantPastOrders;
            renderAdminDeliveries();
            renderAdminMarketplacePayouts();
            renderAdminOrderTable();
            renderAdminMarketplaceRequests();
            renderAdminMarketplaceAudit();
            renderMerchantMarketplaceNotifications();
            renderMerchantActiveOrders();
            renderMerchantOrders();
            renderCustomerOrders();
            updateMerchantOrderMetrics();
            refreshRiderWorkflow();
            showToast(`Delivery ${delivery.order} updated.`);
            return;
        }
        if (button.dataset.deliveryDelete) {
            if (merchantActiveDeliveryStatuses.includes(delivery.status)) {
                showToast('Active deliveries cannot be removed.');
                return;
            }
            if (!window.confirm(`Delete delivery record ${delivery.order}?`)) return;
            const nextDeliveries = merchantDeliveries.filter(record => String(record.id) !== id);
            if (!saveMerchantCollection('kiryaMerchantDeliveries', nextDeliveries)) return;
            merchantDeliveries = nextDeliveries;
            renderAdminDeliveries();
            renderAdminMarketplacePayouts();
            renderAdminMarketplaceAudit();
            renderAdminNav();
            showToast('Delivery record deleted.');
        }
    });
    renderAdminDeliveries();
}

async function refreshAdminVendors() {
    const status = document.getElementById('adminVendorStatusMessage');
    const refreshButton = document.getElementById('adminVendorRefresh');
    if (refreshButton) refreshButton.disabled = true;
    if (status) status.textContent = 'Loading businesses from the production catalog…';
    try {
        const { listAdminMerchantCatalog } = await import('./modules/customer-auth.js');
        adminVendors = await listAdminMerchantCatalog();
        renderAdminVendors();
        if (status) status.textContent = `${adminVendors.length} production business record${adminVendors.length === 1 ? '' : 's'} loaded from Firebase.`;
        return true;
    } catch (error) {
        console.error('Unable to load the production business catalog.', error);
        adminVendors = [];
        renderAdminVendors();
        if (status) status.textContent = error.message || 'The production business catalog could not be loaded.';
        return false;
    } finally {
        if (refreshButton) refreshButton.disabled = false;
    }
}

function renderAdminVendors() {
    const tableBody = document.getElementById('adminVendorTableBody');
    const count = document.getElementById('adminVendorCount');
    if (!tableBody || !count) return;
    const search = (document.getElementById('adminVendorSearch')?.value || '').trim().toLocaleLowerCase();
    const statusFilter = document.getElementById('adminVendorFilter')?.value || 'all';
    const vendors = adminVendors.filter(vendor =>
        (statusFilter === 'all' || vendor.status === statusFilter) &&
        `${vendor.name} ${vendor.category} ${vendor.address} ${vendor.town}`.toLocaleLowerCase().includes(search)
    );
    count.textContent = `${vendors.length} ${vendors.length === 1 ? 'business' : 'businesses'}`;
    const navCount = document.querySelector('.admin-nav-item[data-section="merchants"] .admin-nav-badge');
    if (navCount) navCount.textContent = String(adminVendors.length);
    tableBody.innerHTML = vendors.length ? vendors.map(vendor => `
        <tr>
            <td data-label="Business">
                <div class="admin-vendor-primary"><strong>${escapeHtml(vendor.name)}</strong><button class="admin-vendor-id" type="button" data-copy-merchant="${escapeHtml(vendor.id)}" title="Copy merchant ID">${escapeHtml(vendor.id)}</button></div>
            </td>
            <td data-label="Category">${escapeHtml(vendor.category)}</td>
            <td data-label="Address"><span class="admin-vendor-address">${escapeHtml(vendor.address)}</span><span class="admin-vendor-town">${escapeHtml(vendor.town)}</span></td>
            <td data-label="Active menu items"><span class="admin-vendor-count">${vendor.activeMenuItems}</span></td>
            <td data-label="Status"><span class="status-badge ${vendor.status === 'active' && vendor.orderingEnabled ? 'success' : 'pending'}">${escapeHtml(vendor.status)}</span></td>
            <td data-label="Production readiness">
              <div class="admin-vendor-readiness">
                <span class="readiness-badge ${vendor.ownerLinked ? 'ready' : 'missing'}">${vendor.ownerLinked ? 'Merchant linked' : 'Merchant missing'}</span>
                <span class="readiness-badge ${vendor.activeMenuItems ? 'ready' : 'missing'}">${vendor.activeMenuItems ? 'Menu ready' : 'Menu missing'}</span>
                <span class="readiness-badge ${vendor.deliveryFeeConfigured && vendor.minimumOrderConfigured ? 'ready' : 'missing'}">${vendor.deliveryFeeConfigured && vendor.minimumOrderConfigured ? 'Fees ready' : 'Fees missing'}</span>
              </div>
            </td>
            <td data-label="Actions">
              <div class="admin-vendor-row-actions">
                <button class="mini-btn admin-vendor-action-menu" type="button" data-view-store-menu="${escapeHtml(vendor.name)}" title="View this store's menu items">Menu</button>
                ${!vendor.ownerLinked ? `<button class="mini-btn admin-vendor-action-account" type="button" data-create-merchant="${escapeHtml(vendor.id)}" data-store-name="${escapeHtml(vendor.name)}" title="Create the merchant account for this store">Account</button>` : ''}
                ${vendor.ownerLinked ? `<button class="mini-btn admin-vendor-action-status ${vendor.status === 'active' ? 'danger' : 'primary'}" type="button" data-merchant-status="${escapeHtml(vendor.id)}" data-merchant-action="${vendor.status === 'active' ? 'suspend' : 'approve'}" title="${vendor.status === 'active' ? 'Suspend customer ordering for this store' : 'Approve this store and make it live'}">${vendor.status === 'active' ? 'Suspend' : 'Approve'}</button>` : ''}
              </div>
            </td>
        </tr>
    `).join('') : '<tr><td colspan="7" class="empty-state">No production businesses found. Use the server-backed onboarding form to add one.</td></tr>';
}

async function refreshAdminMerchantMenu() {
    const status = document.getElementById('adminProductSyncStatus');
    try {
        const { listAdminMerchantMenu } = await import('./modules/customer-auth.js');
        adminVendorProducts = await listAdminMerchantMenu();
        renderAdminProducts();
        if (status) status.textContent = `${adminVendorProducts.length} Firebase menu item${adminVendorProducts.length === 1 ? '' : 's'} loaded.`;
    } catch (error) {
        console.error('Unable to load menu items from Firebase.', error);
        if (status) status.textContent = error.message || 'Menu items could not be loaded from Firebase.';
    }
}

function bindAdminVendorManagement() {
    const tableBody = document.getElementById('adminVendorTableBody');
    if (!tableBody || tableBody.dataset.bound === 'true') return;
    tableBody.dataset.bound = 'true';
    tableBody.addEventListener('click', async event => {
        const copyButton = event.target.closest('[data-copy-merchant]');
        if (copyButton) {
            const merchantId = copyButton.dataset.copyMerchant;
            try {
                await navigator.clipboard.writeText(merchantId);
                showToast('Store/merchant ID copied.');
            } catch (error) {
                showToast(`Store/merchant ID: ${merchantId}`);
            }
            return;
        }
        const createMerchantButton = event.target.closest('[data-create-merchant]');
        if (createMerchantButton) {
            const merchantId = createMerchantButton.dataset.createMerchant;
            const storeName = createMerchantButton.dataset.storeName;
            activateAdminSection('users');
            const roleField = document.getElementById('adminStaffRole');
            const merchantField = document.getElementById('adminStaffMerchantId');
            if (roleField) roleField.value = 'merchant';
            roleField?.dispatchEvent(new Event('change'));
            if (merchantField) merchantField.value = merchantId;
            document.getElementById('adminStaffName')?.focus();
            showToast(`Complete the merchant account for ${storeName}.`);
            return;
        }
        const viewMenuButton = event.target.closest('[data-view-store-menu]');
        if (viewMenuButton) {
            const storeName = viewMenuButton.dataset.viewStoreMenu;
            activateAdminSection('products');
            const filter = document.getElementById('adminProductFilter');
            if (filter) {
                if (![...filter.options].some(option => option.value === storeName)) {
                    filter.add(new Option(storeName, storeName));
                }
                filter.value = storeName;
            }
            renderAdminProducts();
            document.getElementById('adminProductSearch')?.focus();
            return;
        }
        const button = event.target.closest('[data-merchant-status]');
        if (!button) return;
        const merchantId = button.dataset.merchantStatus;
        const decision = button.dataset.merchantAction;
        if (!window.confirm(decision === 'approve'
            ? 'Approve this store and make it live for customers?'
            : 'Suspend this store and stop customer ordering?')) return;
        button.disabled = true;
        try {
            const auth = await import('./modules/customer-auth.js');
            await auth.setMerchantApprovalStatus(merchantId, decision);
            showToast(decision === 'approve' ? 'Store approved and live.' : 'Store suspended.');
            await refreshAdminVendors();
        } catch (error) {
            button.disabled = false;
            showToast(error.message || 'Store status could not be updated.');
        }
    });
    document.getElementById('adminVendorSearch')?.addEventListener('input', renderAdminVendors);
    document.getElementById('adminVendorFilter')?.addEventListener('change', renderAdminVendors);
    document.getElementById('adminVendorRefresh')?.addEventListener('click', refreshAdminVendors);
    void refreshAdminVendors();
}

function setAdminProductFormVisible(visible) {
    const form = document.getElementById('adminProductForm');
    const toggle = document.getElementById('toggleAdminProductForm');
    if (!form) return;
    form.hidden = !visible;
    if (toggle) {
        toggle.setAttribute('aria-expanded', String(visible));
        toggle.textContent = visible ? 'Close form' : 'Add product';
    }
    if (visible) openLegacyFormDialog(form);
    else closeLegacyFormDialog(form);
}

function resetAdminProductForm() {
    const form = document.getElementById('adminProductForm');
    if (!form) return;
    form.reset();
    editingAdminProductId = null;
    document.getElementById('adminProductActive').checked = true;
    document.getElementById('adminProductFormTitle').textContent = 'Add a product';
    document.getElementById('adminProductSubmit').textContent = 'Add product';
    document.getElementById('adminProductCancel').hidden = true;
    document.getElementById('adminProductPhotoUploadStatus').textContent = '';
    updateAdminProductImagePreview('');
    setAdminProductFormVisible(false);
}

let editingAdminProductId = null;

function updateAdminProductImagePreview(imageValue) {
    const preview = document.getElementById('adminProductImagePreview');
    const status = document.getElementById('adminProductImagePreviewStatus');
    if (!preview || !status) return;
    preview.querySelector('img')?.remove();
    const source = getProductPhotoSource(imageValue);
    preview.classList.remove('image-error');
    if (!source) {
        status.textContent = 'Product photo preview appears here';
        preview.classList.remove('has-image');
        return;
    }
    const image = document.createElement('img');
    image.alt = 'Product photo preview';
    image.onload = () => {
        status.textContent = '';
        preview.classList.add('has-image');
        preview.classList.remove('image-error');
    };
    image.onerror = () => {
        image.remove();
        status.textContent = 'Photo could not be displayed. Check the image URL.';
        preview.classList.remove('has-image');
        preview.classList.add('image-error');
    };
    image.src = source;
    preview.appendChild(image);
}

function renderAdminProducts() {
    const products = getAdminVendorProducts();
    const tableBody = document.getElementById('adminProductTableBody');
    const count = document.getElementById('adminProductCount');
    const vendorSelect = document.getElementById('adminProductVendor');
    const vendorFilter = document.getElementById('adminProductFilter');
    if (!tableBody || !count || !vendorSelect || !vendorFilter) return;

    const vendors = [...new Set([...adminVendors.map(vendor => vendor.name), ...products.map(product => product.vendorName)])]
        .sort((first, second) => first.localeCompare(second));
    const selectedVendor = vendorSelect.value;
    const selectedFilter = vendorFilter.value || 'all';
    vendorSelect.innerHTML = vendors.map(name => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('');
    vendorFilter.innerHTML = `<option value="all">All vendors</option>${vendors.map(name => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('')}`;
    if (vendors.includes(selectedVendor)) vendorSelect.value = selectedVendor;
    if (selectedFilter === 'all' || vendors.includes(selectedFilter)) vendorFilter.value = selectedFilter;

    const search = (document.getElementById('adminProductSearch')?.value || '').trim().toLocaleLowerCase();
    const shown = products.filter(product =>
        (vendorFilter.value === 'all' || product.vendorName === vendorFilter.value) &&
        `${product.id} ${product.name} ${product.vendorName} ${product.category} ${product.description}`.toLocaleLowerCase().includes(search)
    );
    count.textContent = `${shown.length} ${shown.length === 1 ? 'product' : 'products'}`;
    const navCount = document.querySelector('.admin-nav-item[data-section="products"] .admin-nav-badge');
    if (navCount) navCount.textContent = String(products.length);
    tableBody.innerHTML = shown.length ? shown.map(product => `
        <tr>
            <td class="admin-product-photo-cell">${getProductPhotoSource(product.image)
                ? `<img src="${escapeHtml(getProductPhotoSource(product.image))}" alt="${escapeHtml(product.name)}" loading="lazy">`
                : '<span class="admin-product-photo-placeholder">No photo</span>'}</td>
            <td><code class="admin-product-id">${escapeHtml(product.id)}</code></td>
            <td><strong>${escapeHtml(product.name)}</strong>${product.sample ? '<small class="admin-table-area">Sample product</small>' : ''}</td>
            <td>${escapeHtml(product.vendorName)}</td>
            <td>${escapeHtml(product.category)}</td>
            <td>${formatMerchantCurrency(product.price)}</td>
            <td><span class="status-badge ${product.approvalStatus === 'pending_approval' ? 'pending' : product.inStock === true ? 'success' : 'danger'}">${product.approvalStatus === 'pending_approval' ? 'Pending approval' : product.inStock === true ? 'In stock' : 'Out of stock'}</span></td>
            <td class="admin-vendor-actions">
                <button class="mini-btn" type="button" data-product-edit="${escapeHtml(product.id)}">Edit</button>
                ${product.approvalStatus === 'pending_approval' ? `<button class="mini-btn" type="button" data-product-approve="${escapeHtml(product.id)}">Approve</button>` : ''}
                <button class="mini-btn" type="button" data-product-toggle="${escapeHtml(product.id)}">${product.inStock === true ? 'Mark out of stock' : 'Mark in stock'}</button>
                <button class="mini-btn danger" type="button" data-product-delete="${escapeHtml(product.id)}">Delete</button>
            </td>
        </tr>
    `).join('') : `<tr><td colspan="8" class="empty-state">${adminVendors.length
        ? 'No store menu items match this search.'
        : 'No stores exist yet. Add and link a real store before creating store menu items.'}</td></tr>`;
}

function bindAdminProductManagement() {
    const form = document.getElementById('adminProductForm');
    const tableBody = document.getElementById('adminProductTableBody');
    if (!form || !tableBody || form.dataset.bound === 'true') return;
    form.dataset.bound = 'true';
    form.addEventListener('submit', event => {
        event.preventDefault();
        if (!form.reportValidity()) return;
        const values = Object.fromEntries(new FormData(form).entries());
        const name = String(values.name).trim();
        const vendorName = String(values.vendorName);
        const price = Number(values.price);
        if (!Number.isFinite(price) || price <= 0) {
            showToast('Enter a product price greater than zero.');
            return;
        }
        const existing = getAdminVendorProducts().find(product => product.id === editingAdminProductId);
        if ((!existing || vendorName !== existing.vendorName) &&
            !adminVendors.some(vendor => vendor.name === vendorName && vendor.status === 'Active')) {
            showToast('Register and activate the vendor before adding products.');
            return;
        }
        let source = existing?.source || 'admin';
        let sourceId = existing?.sourceId;
        const product = {
            id: existing?.id || `${source}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            vendorName,
            name,
            category: String(values.category).trim(),
            description: String(values.description).trim(),
            price,
            image: String(values.image).trim(),
            active: document.getElementById('adminProductActive').checked,
            sample: existing?.sample || false,
            source,
            ...(sourceId !== undefined ? { sourceId } : {})
        };
        const nextProducts = existing
            ? getAdminVendorProducts().map(record => record.id === existing.id ? product : record)
            : [...getAdminVendorProducts(), product];
        if (!saveAdminVendorProducts(nextProducts)) return;
        resetAdminProductForm();
        renderAdminProducts();
        showToast(existing ? 'Product updated.' : 'Product added to the catalog.');
    });

    document.getElementById('toggleAdminProductForm')?.addEventListener('click', () => {
        if (form.hidden) {
            resetAdminProductForm();
            setAdminProductFormVisible(true);
            document.getElementById('adminProductName').focus();
            return;
        }
        resetAdminProductForm();
    });
    document.getElementById('adminProductImage').addEventListener('input', event => updateAdminProductImagePreview(event.target.value));
    bindProductPhotoUpload({
        inputId: 'adminProductImageFile',
        imageInputId: 'adminProductImage',
        statusId: 'adminProductPhotoUploadStatus',
        saveButtonId: 'adminProductSubmit',
        updatePreview: updateAdminProductImagePreview
    });
    document.getElementById('adminProductCancel').addEventListener('click', resetAdminProductForm);
    document.getElementById('adminProductSearch').addEventListener('input', renderAdminProducts);
    document.getElementById('adminProductFilter').addEventListener('change', renderAdminProducts);
    tableBody.addEventListener('click', async event => {
        const button = event.target.closest('button');
        if (!button) return;
        const requestedId = button.dataset.productEdit || button.dataset.productToggle ||
            button.dataset.productDelete || button.dataset.productApprove;
        const product = getAdminVendorProducts().find(record =>
            record.id === requestedId
        );
        if (!product) return;
        if (product.source === 'firestore') {
            if (button.dataset.productEdit) {
                openSectionAction('adminProduct', 'Edit Menu Item',
                    document.querySelector('#adminScreen [data-section="products"]'),
                    'admin-products',
                    'Updates are reviewed and persisted to the Firebase menu.',
                    {
                        itemId: product.id,
                        initialValues: {
                            merchantId: product.merchantId,
                            name: product.name,
                            category: product.category,
                            price: product.price,
                            addons: (product.addons || []).map(addon => `${addon.name}=${addon.price}`).join('; '),
                            image: product.image || '',
                            description: product.description || ''
                        }
                    });
                return;
            }
            button.disabled = true;
            try {
                const {
                    deleteMerchantMenuItem,
                    setMerchantMenuItemApproval,
                    setMerchantMenuItemAvailability
                } = await import('./modules/customer-auth.js');
                if (button.dataset.productApprove) {
                    await setMerchantMenuItemApproval(product.merchantId, product.id, 'approved');
                } else if (button.dataset.productToggle) {
                    await setMerchantMenuItemAvailability(product.merchantId, product.id, product.inStock !== true);
                } else if (button.dataset.productDelete) {
                    if (!window.confirm(`Remove ${product.name} from ${product.vendorName}?`)) return;
                    await deleteMerchantMenuItem(product.merchantId, product.id);
                }
                await refreshAdminMerchantMenu();
            } catch (error) {
                console.error('Unable to update the Firebase menu item.', error);
                showToast(error.message || 'The menu item could not be updated.');
            } finally {
                button.disabled = false;
            }
            return;
        }
        if (button.dataset.productEdit) {
            editingAdminProductId = product.id;
            document.getElementById('adminProductVendor').value = product.vendorName;
            document.getElementById('adminProductName').value = product.name;
            document.getElementById('adminProductCategory').value = product.category;
            document.getElementById('adminProductPrice').value = product.price;
            document.getElementById('adminProductImage').value = product.image;
            document.getElementById('adminProductImageFile').value = '';
            document.getElementById('adminProductPhotoUploadStatus').textContent = '';
            updateAdminProductImagePreview(product.image);
            document.getElementById('adminProductDescription').value = product.description;
            document.getElementById('adminProductActive').checked = product.active;
            document.getElementById('adminProductFormTitle').textContent = `Edit ${product.name}`;
            document.getElementById('adminProductSubmit').textContent = 'Save changes';
            document.getElementById('adminProductCancel').hidden = false;
            setAdminProductFormVisible(true);
            document.getElementById('adminProductName').focus();
            return;
        }
        if (button.dataset.productToggle) {
            if (!saveAdminVendorProducts(getAdminVendorProducts().map(record =>
                record.id === product.id ? { ...record, active: !record.active } : record
            ))) return;
            renderAdminProducts();
            return;
        }
        if (button.dataset.productDelete && window.confirm(`Delete ${product.name} from ${product.vendorName}?`)) {
            if (!saveAdminVendorProducts(getAdminVendorProducts().filter(record => record.id !== product.id))) return;
            if (editingAdminProductId === product.id) resetAdminProductForm();
            renderAdminProducts();
        }
    });
    renderAdminProducts();
}

function renderAdminLocationSections() {
    const host = document.getElementById('adminLocationSections');
    if (!host || host.dataset.generated === 'true') return;
    const typeLabels = {
        region: 'region',
        district: 'district',
        town: 'town',
        city: 'city',
        landmark: 'landmark',
        townOrCity: 'town or city'
    };
    host.innerHTML = adminLocationSectionConfig.map(({ type, section, label, parentType }) => {
        const parentLabel = parentType ? typeLabels[parentType] : '';
        const singular = type[0].toLocaleUpperCase() + type.slice(1);
        return `
          <div class="admin-section" data-section="${section}">
            <div class="dashboard-card admin-location-card" data-admin-location-type="${type}">
              <div class="section-header admin-location-header">
                <div><h3>${label}</h3><p>Manage the live cloud directory used by customer delivery addresses.</p></div>
                <div class="admin-location-header-actions">
                  <span class="tiny-pill" data-location-count="${type}">Loading…</span>
                  <button class="mini-btn" type="button" data-location-add="${type}">Add ${type}</button>
                </div>
              </div>
              <form class="admin-vendor-form admin-location-form" data-location-form="${type}" hidden>
                <div class="admin-vendor-form-grid">
                  <label>${singular} name<input name="name" type="text" maxlength="100" required autocomplete="off"></label>
                  ${parentType ? `<label data-location-parent-wrap="${type}">${parentLabel[0].toUpperCase()}${parentLabel.slice(1)}<select name="parentId" required><option value="">Choose ${parentLabel}</option></select></label>` : ''}
                  <label class="admin-vendor-checkbox"><input name="active" type="checkbox" checked> Active and available to customers</label>
                </div>
                <div class="admin-vendor-form-actions">
                  <button class="ghost-btn" type="button" data-location-cancel="${type}">Cancel</button>
                  <button class="merchant-button-primary" type="submit">Save ${singular}</button>
                </div>
              </form>
              <div class="table-wrap admin-delivery-location-table-wrap">
                <table class="admin-table admin-delivery-location-table">
                  <thead><tr><th>${singular}</th><th>${parentType ? parentLabel : 'Parent'}</th><th>Status</th><th>Actions</th></tr></thead>
                  <tbody data-location-table="${type}" aria-live="polite"><tr><td colspan="4" class="empty-state">Loading cloud locations…</td></tr></tbody>
                </table>
              </div>
            </div>
          </div>`;
    }).join('');
    host.dataset.generated = 'true';
}

function renderAdminMenuCategorySection() {
    const host = document.getElementById('adminMenuCategorySectionHost');
    if (!host || host.dataset.generated === 'true') return;
    host.innerHTML = `
      <div class="admin-section" data-section="menuCategories">
        <div class="dashboard-card admin-category-card">
          <div class="section-header admin-category-header">
            <div><h3>Menu categories</h3><p>Manage cuisine and menu categories used by restaurant item forms and customer filters.</p></div>
            <div class="admin-category-header-actions">
              <span class="tiny-pill" id="adminMenuCategoryCount">Loading…</span>
              <button class="mini-btn" type="button" data-menu-category-add>Add menu category</button>
            </div>
          </div>
          <form class="admin-vendor-form admin-category-form" data-menu-category-form hidden>
            <div class="admin-vendor-form-grid">
              <label>Menu category name<input name="name" type="text" maxlength="60" required autocomplete="off"></label>
              <label>Image URL or asset path<input name="image" type="text" maxlength="2048" required placeholder="assets/chicken-biryani.png"></label>
              <label class="admin-vendor-checkbox"><input name="active" type="checkbox" checked> Active and available for menu items</label>
              <div class="admin-category-image-preview" data-menu-category-preview aria-live="polite"><span>Category image preview</span></div>
            </div>
            <div class="admin-vendor-form-actions">
              <button class="ghost-btn" type="button" data-menu-category-cancel>Cancel</button>
              <button class="merchant-button-primary" type="submit">Save menu category</button>
            </div>
          </form>
          <div class="table-wrap admin-category-table-wrap">
            <table class="admin-table admin-category-table">
              <thead><tr><th>Picture</th><th>Menu category</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody data-menu-category-table aria-live="polite"><tr><td colspan="4" class="empty-state">Loading menu categories…</td></tr></tbody>
            </table>
          </div>
        </div>
      </div>`;
    host.dataset.generated = 'true';
}

function renderAdminMenuCategoryTable() {
    const body = document.querySelector('[data-menu-category-table]');
    const count = document.getElementById('adminMenuCategoryCount');
    if (!body || !count) return;
    const categories = adminCategories
        .filter(category => category.kind === 'cuisine')
        .sort((first, second) =>
            (Number(first.order) || 0) - (Number(second.order) || 0) ||
            first.name.localeCompare(second.name)
        );
    count.textContent = `${categories.filter(category => category.active).length} active · ${categories.length} total`;
    const navBadge = document.querySelector('.admin-nav-item[data-section="menuCategories"] .admin-nav-badge');
    if (navBadge) navBadge.textContent = String(categories.filter(category => category.active).length);
    body.innerHTML = categories.length ? categories.map(category => {
        const image = getProductPhotoSource(category.image);
        return `
          <tr>
            <td>${image ? `<img class="admin-category-table-image" src="${escapeHtml(image)}" alt="${escapeHtml(category.name)}" loading="lazy">` : '—'}</td>
            <td><strong>${escapeHtml(category.name)}</strong></td>
            <td><span class="status-badge ${category.active ? 'success' : 'danger'}">${category.active ? 'Active' : 'Inactive'}</span></td>
            <td class="admin-category-actions">
              <button class="mini-btn" type="button" data-menu-category-action="edit" data-menu-category-id="${escapeHtml(category.id)}">Edit</button>
              <button class="mini-btn ${category.active ? 'danger' : ''}" type="button" data-menu-category-action="status" data-menu-category-id="${escapeHtml(category.id)}">${category.active ? 'Deactivate' : 'Activate'}</button>
              <button class="mini-btn danger" type="button" data-menu-category-action="delete" data-menu-category-id="${escapeHtml(category.id)}">Delete</button>
            </td>
          </tr>`;
    }).join('') : '<tr><td colspan="4" class="empty-state">No menu categories found.</td></tr>';
}

function resetAdminMenuCategoryForm(form) {
    form.reset();
    form.dataset.editId = '';
    form.dataset.photoDataUrl = '';
    form.hidden = true;
    updateGlobalMenuPhotoPreview(form);
    const preview = form.querySelector('[data-menu-category-preview]');
    preview.replaceChildren(document.createTextNode('Category image preview'));
}

function updateAdminMenuCategoryPreview(form) {
    const preview = form.querySelector('[data-menu-category-preview]');
    const source = getProductPhotoSource(form.elements.namedItem('image').value);
    preview.replaceChildren();
    if (!source) {
        preview.appendChild(document.createTextNode('Enter a secure image URL or an asset path.'));
        return;
    }
    const image = document.createElement('img');
    image.src = source;
    image.alt = 'Menu category preview';
    preview.appendChild(image);
}

function bindAdminMenuCategoryManagement() {
    const host = document.getElementById('adminMenuCategorySectionHost');
    if (!host || host.dataset.bound === 'true') return;
    host.dataset.bound = 'true';
    host.addEventListener('input', event => {
        if (event.target.name === 'image') updateAdminMenuCategoryPreview(event.target.closest('form'));
    });
    host.addEventListener('click', async event => {
        const button = event.target.closest('button');
        if (!button) return;
        const form = host.querySelector('[data-menu-category-form]');
        if (button.hasAttribute('data-menu-category-add')) {
            form.reset();
            form.dataset.editId = '';
            form.hidden = false;
            updateAdminMenuCategoryPreview(form);
            form.elements.namedItem('name').focus();
            return;
        }
        if (button.hasAttribute('data-menu-category-cancel')) {
            resetAdminMenuCategoryForm(form);
            return;
        }
        const action = button.dataset.menuCategoryAction;
        const id = button.dataset.menuCategoryId;
        if (!action || !id) return;
        const category = adminCategories.find(item => item.id === id);
        if (!category) return;
        if (action === 'edit') {
            form.dataset.editId = id;
            form.elements.namedItem('name').value = category.name;
            form.elements.namedItem('image').value = category.image;
            form.elements.namedItem('active').checked = category.active;
            form.hidden = false;
            updateAdminMenuCategoryPreview(form);
            form.elements.namedItem('name').focus();
            return;
        }
        try {
            const api = await import('./modules/customer-auth.js');
            if (action === 'status') await api.setCategoryStatus(id, !category.active);
            if (action === 'delete') {
                if (!window.confirm(`Delete ${category.name} from menu categories?`)) return;
                await api.deleteCategory(id);
            }
            await loadAdminCategoryDirectory(true);
            await loadCustomerCategories(true);
            renderAdminMenuCategoryTable();
            showToast(action === 'delete' ? 'Menu category deleted.' : 'Menu category status updated.');
        } catch (error) {
            showToast(error.message || 'The menu category could not be updated.');
        }
    });
    host.addEventListener('submit', async event => {
        const form = event.target.closest('form[data-menu-category-form]');
        if (!form) return;
        event.preventDefault();
        if (!form.reportValidity()) return;
        const payload = {
            name: form.elements.namedItem('name').value.trim(),
            kind: 'cuisine',
            image: form.elements.namedItem('image').value.trim(),
            vendorTypes: ['Restaurant'],
            businessTypes: ['Restaurant'],
            active: form.elements.namedItem('active').checked
        };
        if (form.dataset.editId) payload.id = form.dataset.editId;
        const isEditing = Boolean(form.dataset.editId);
        const submitButton = form.querySelector('[type="submit"]');
        submitButton.disabled = true;
        try {
            await (await import('./modules/customer-auth.js')).saveCategory(payload);
            await loadAdminCategoryDirectory(true);
            await loadCustomerCategories(true);
            renderAdminMenuCategoryTable();
            resetAdminMenuCategoryForm(form);
            showToast(isEditing ? 'Menu category updated.' : 'Menu category added.');
        } catch (error) {
            showToast(error.message || 'The menu category could not be saved.');
        } finally {
            submitButton.disabled = false;
        }
    });
}

function renderAdminCategorySection() {
    const host = document.getElementById('adminCategorySectionHost');
    if (!host || host.dataset.generated === 'true') return;
    host.innerHTML = `
      <div class="admin-section" data-section="categories">
        <div class="dashboard-card admin-category-card">
          <div class="section-header admin-category-header">
            <div><h3>Store categories</h3><p>Manage the exact business types shown on the Customer Home screen.</p></div>
            <div class="admin-category-header-actions">
              <span class="tiny-pill" id="adminCategoryCount">Loading…</span>
              <button class="mini-btn" type="button" data-category-add>Add category</button>
            </div>
          </div>
          <form class="admin-vendor-form admin-category-form" data-category-form hidden>
            <div class="admin-vendor-form-grid">
              <label>Category name<input name="name" type="text" maxlength="60" required autocomplete="off"></label>
              <label>Image URL or asset path<input name="image" type="text" maxlength="2048" required placeholder="assets/category-image.png" autocomplete="url"></label>
              <label>Business types
                <select name="vendorTypes" multiple size="6" aria-describedby="adminCategoryBusinessTypesHelp">
                  ${['Restaurant', 'Grocery', 'Pharmacy', 'Retail', 'Bar'].map(type => `<option value="${type}">${type}</option>`).join('')}
                </select>
                <small id="adminCategoryBusinessTypesHelp">Choose the business types shown in this category. Leave empty for browse-only categories.</small>
              </label>
              <label class="admin-vendor-checkbox"><input name="active" type="checkbox" checked> Active and visible to customers</label>
              <div class="admin-category-image-preview" data-category-preview aria-live="polite"><span>Category image preview</span></div>
            </div>
            <div class="admin-vendor-form-actions">
              <button class="ghost-btn" type="button" data-category-cancel>Cancel</button>
              <button class="merchant-button-primary" type="submit">Save category</button>
            </div>
          </form>
          <div class="table-wrap admin-category-table-wrap">
            <table class="admin-table admin-category-table">
              <thead><tr><th>Image</th><th>Category</th><th>Business types</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody data-category-table aria-live="polite"><tr><td colspan="5" class="empty-state">Loading cloud categories…</td></tr></tbody>
            </table>
          </div>
        </div>
      </div>`;
    host.dataset.generated = 'true';
}

function renderAdminCategoryTable() {
    const body = document.querySelector('[data-category-table]');
    const count = document.getElementById('adminCategoryCount');
    if (!body || !count) return;
    const categories = [...adminCategories]
        .filter(category => category.kind === 'business')
        .sort((first, second) =>
        (Number(first.order) || 0) - (Number(second.order) || 0) ||
        first.name.localeCompare(second.name)
    );
    count.textContent = `${categories.filter(category => category.active).length} active · ${categories.length} total`;
    const navBadge = document.querySelector('.admin-nav-item[data-section="categories"] .admin-nav-badge');
    if (navBadge) navBadge.textContent = String(categories.filter(category => category.active).length);
    body.innerHTML = categories.length ? categories.map(category => {
        const image = getProductPhotoSource(category.image);
        return `
          <tr>
            <td>${image ? `<img class="admin-category-table-image" src="${escapeHtml(image)}" alt="${escapeHtml(category.name)}" loading="lazy">` : '—'}</td>
            <td>${escapeHtml(category.name)}</td>
            <td>${escapeHtml(category.vendorTypes.join(', ') || 'Browse only')}</td>
            <td><span class="status-badge ${category.active ? 'success' : 'danger'}">${category.active ? 'Active' : 'Inactive'}</span></td>
            <td class="admin-category-actions">
              <button class="mini-btn" type="button" data-category-action="edit" data-category-id="${escapeHtml(category.id)}">Edit</button>
              <button class="mini-btn ${category.active ? 'danger' : ''}" type="button" data-category-action="status" data-category-id="${escapeHtml(category.id)}">${category.active ? 'Deactivate' : 'Activate'}</button>
              <button class="mini-btn danger" type="button" data-category-action="delete" data-category-id="${escapeHtml(category.id)}">Delete</button>
            </td>
          </tr>`;
    }).join('') : `<tr><td colspan="5" class="empty-state">${adminCategoryDirectoryError ? 'Could not load cloud categories. Reopen this section to retry.' : 'No categories yet. Add one above.'}</td></tr>`;
}

async function loadAdminCategoryDirectory(force = false) {
    if (adminCategoryLoadPromise) {
        await adminCategoryLoadPromise;
        if (!force) return;
    }
    if (!force && adminCategoriesLoaded) {
        renderAdminCategoryTable();
        return;
    }
    adminCategoryLoadPromise = (async () => {
        const { initializeCategoryDirectory, listAdminCategories } =
            await import('./modules/customer-auth.js');
        let categories = await listAdminCategories();
        if (!categories.length) {
            await initializeCategoryDirectory();
            categories = await listAdminCategories();
        }
        adminCategories = categories;
        adminCategoriesLoaded = true;
        adminCategoryDirectoryError = false;
        renderAdminCategoryTable();
    })();
    try {
        await adminCategoryLoadPromise;
    } catch (error) {
        adminCategoryDirectoryError = true;
        renderAdminCategoryTable();
        throw error;
    } finally {
        adminCategoryLoadPromise = null;
    }
}

function resetAdminCategoryForm(form) {
    form.reset();
    form.dataset.editId = '';
    form.hidden = true;
    const preview = form.querySelector('[data-category-preview]');
    preview.replaceChildren(document.createTextNode('Category image preview'));
}

function updateAdminCategoryImagePreview(form) {
    const preview = form.querySelector('[data-category-preview]');
    const source = getProductPhotoSource(form.elements.namedItem('image').value);
    preview.replaceChildren();
    if (!source) {
        preview.appendChild(document.createTextNode('Enter a secure image URL or an asset path.'));
        return;
    }
    const image = document.createElement('img');
    image.src = source;
    image.alt = 'Category preview';
    preview.appendChild(image);
}

function bindAdminCategoryManagement() {
    const host = document.getElementById('adminCategorySectionHost');
    if (!host || host.dataset.bound === 'true') return;
    host.dataset.bound = 'true';
    host.addEventListener('input', event => {
        const form = event.target.closest('form[data-category-form]');
        if (form && event.target.name === 'image') updateAdminCategoryImagePreview(form);
    });
    host.addEventListener('click', async event => {
        const button = event.target.closest('button');
        if (!button) return;
        const form = host.querySelector('[data-category-form]');
        if (button.hasAttribute('data-category-add')) {
            form.reset();
            form.dataset.editId = '';
            form.hidden = false;
            updateAdminCategoryImagePreview(form);
            form.elements.namedItem('name').focus();
            return;
        }
        if (button.hasAttribute('data-category-cancel')) {
            resetAdminCategoryForm(form);
            return;
        }
        const { categoryAction: action, categoryId: id } = button.dataset;
        if (!action || !id) return;
        const category = adminCategories.find(item => item.id === id);
        if (!category) return;
        if (action === 'edit') {
            form.dataset.editId = category.id;
            form.elements.namedItem('name').value = category.name;
            form.elements.namedItem('image').value = category.image;
            [...form.elements.namedItem('vendorTypes').options].forEach(option => {
                option.selected = category.vendorTypes.includes(option.value);
            });
            form.elements.namedItem('active').checked = category.active;
            form.hidden = false;
            updateAdminCategoryImagePreview(form);
            form.elements.namedItem('name').focus();
            return;
        }
        try {
            const api = await import('./modules/customer-auth.js');
            if (action === 'status') {
                await api.setCategoryStatus(id, !category.active);
            } else if (action === 'delete') {
                if (!window.confirm(`Delete ${category.name} from customer browsing?`)) return;
                await api.deleteCategory(id);
            }
            await loadAdminCategoryDirectory(true);
            await loadCustomerCategories(true);
            showToast(action === 'delete' ? 'Category deleted from the cloud.' : 'Category status updated.');
        } catch (error) {
            console.error('Unable to update the cloud category.', error);
            showToast(error.message || 'The category could not be updated.');
        }
    });
    host.addEventListener('submit', async event => {
        const form = event.target.closest('form[data-category-form]');
        if (!form) return;
        event.preventDefault();
        if (!form.reportValidity()) return;
        const category = {
            name: form.elements.namedItem('name').value.trim(),
            kind: 'business',
            image: form.elements.namedItem('image').value.trim(),
            vendorTypes: [...form.elements.namedItem('vendorTypes').selectedOptions].map(option => option.value),
            active: form.elements.namedItem('active').checked
        };
        const isEditing = Boolean(form.dataset.editId);
        if (isEditing) category.id = form.dataset.editId;
        const submitButton = form.querySelector('[type="submit"]');
        submitButton.disabled = true;
        try {
            const api = await import('./modules/customer-auth.js');
            await api.saveCategory(category);
            await loadAdminCategoryDirectory(true);
            await loadCustomerCategories(true);
            resetAdminCategoryForm(form);
            showToast(isEditing ? 'Category updated in the cloud.' : 'Category added to the cloud.');
        } catch (error) {
            console.error('Unable to save the cloud category.', error);
            showToast(error.message || 'The category could not be saved.');
        } finally {
            submitButton.disabled = false;
        }
    });
}

function getAdminLocationParentLabel(node) {
    if (!node.parentId) return 'Uganda';
    return adminDeliveryLocationNodes.find(parent => parent.id === node.parentId)?.name || 'Unavailable parent';
}

function renderAdminLocationTables() {
    adminLocationSectionConfig.forEach(({ type, parentType, label }) => {
        const rows = adminDeliveryLocationNodes
            .filter(node => node.type === type)
            .sort((first, second) => first.name.localeCompare(second.name));
        const count = document.querySelector(`[data-location-count="${type}"]`);
        if (count) {
            count.textContent = `${rows.filter(node => node.active).length} active · ${rows.length} total`;
        }
        const tableBody = document.querySelector(`[data-location-table="${type}"]`);
        if (tableBody) {
            tableBody.innerHTML = rows.length ? rows.map(node => `
              <tr>
                <td>${escapeHtml(node.name)}</td>
                <td>${escapeHtml(getAdminLocationParentLabel(node))}</td>
                <td><span class="status-badge ${node.active ? 'success' : 'danger'}">${node.active ? 'Active' : 'Inactive'}</span></td>
                <td class="admin-delivery-location-actions">
                  <button class="mini-btn" type="button" data-location-action="edit" data-location-id="${escapeHtml(node.id)}">Edit</button>
                  <button class="mini-btn ${node.active ? 'danger' : ''}" type="button" data-location-action="status" data-location-id="${escapeHtml(node.id)}">${node.active ? 'Deactivate' : 'Activate'}</button>
                  <button class="mini-btn danger" type="button" data-location-action="delete" data-location-id="${escapeHtml(node.id)}">Delete</button>
                </td>
              </tr>`).join('') : `<tr><td colspan="4" class="empty-state">${adminDeliveryLocationLoadError ? 'Could not load cloud locations. Reopen this section to retry.' : `No ${label.toLocaleLowerCase()} yet. Add one above.`}</td></tr>`;
        }

        if (!parentType) return;
        const allowedParentTypes = parentType === 'townOrCity' ? ['town', 'city'] : [parentType];
        const parents = adminDeliveryLocationNodes
            .filter(node => allowedParentTypes.includes(node.type))
            .sort((first, second) => first.name.localeCompare(second.name));
        const select = document.querySelector(`[data-location-form="${type}"] select[name="parentId"]`);
        if (!select) return;
        const selected = select.value;
        const prompt = parentType === 'townOrCity' ? 'Choose town or city' : `Choose ${parentType}`;
        select.replaceChildren(new Option(prompt, ''));
        parents.forEach(parent => {
            const option = new Option(`${parent.name}${parent.active ? '' : ' (inactive)'}`, parent.id);
            select.add(option);
        });
        select.value = selected;
    });
    adminLocationSectionConfig.forEach(({ type, section }) => {
        const navBadge = document.querySelector(`.admin-nav-item[data-section="${section}"] .admin-nav-badge`);
        if (navBadge) navBadge.textContent = String(adminDeliveryLocationNodes.filter(node => node.type === type && node.active).length);
    });
}

function setAdminDeliveryLocationNodes(nodes) {
    adminDeliveryLocationNodes = nodes;
    deliveryLocationNodes = nodes;
    deliveryLocationDirectoryLoaded = true;
    deliveryLocationDirectoryError = false;
    adminDeliveryLocationLoadError = false;
    if (typeof merchantProfile !== 'undefined') {
        populateVendorLocationFields(merchantProfile.location || {});
        renderVendorServiceAreaOptions(merchantProfile.serviceAreas || []);
    }
    renderAdminLocationTables();
    renderHomeRestaurants();
    if (document.getElementById('deliveryLocationScreen')?.classList.contains('active')) {
        renderDeliveryLocationPicker();
    }
}

async function loadAdminDeliveryLocationDirectory(force = false) {
    if (!force && adminDeliveryLocationDirectoryLoaded) {
        renderAdminLocationTables();
        return;
    }
    if (adminDeliveryLocationLoadPromise) return adminDeliveryLocationLoadPromise;
    adminDeliveryLocationLoadPromise = (async () => {
        const {
            initializeDeliveryLocationDirectory,
            listAdminDeliveryLocations
        } = await import('./modules/customer-auth.js');
        let locations = await listAdminDeliveryLocations();
        if (!locations.length) {
            await initializeDeliveryLocationDirectory();
            locations = await listAdminDeliveryLocations();
        }
        setAdminDeliveryLocationNodes(locations);
        adminDeliveryLocationDirectoryLoaded = true;
    })();
    try {
        await adminDeliveryLocationLoadPromise;
    } catch (error) {
        adminDeliveryLocationLoadError = true;
        renderAdminLocationTables();
        throw error;
    } finally {
        adminDeliveryLocationLoadPromise = null;
    }
}

function resetAdminLocationForm(form) {
    form.reset();
    form.dataset.editId = '';
    form.hidden = true;
}

function bindAdminLocationManagement() {
    const host = document.getElementById('adminLocationSections');
    if (!host || host.dataset.bound === 'true') return;
    host.dataset.bound = 'true';
    host.addEventListener('click', async event => {
        const button = event.target.closest('button');
        if (!button) return;
        const type = button.dataset.locationAdd || button.dataset.locationCancel;
        if (type) {
            const form = host.querySelector(`[data-location-form="${type}"]`);
            if (!form) return;
            if (button.dataset.locationAdd) {
                form.reset();
                form.dataset.editId = '';
                const parentSelect = form.elements.namedItem('parentId');
                if (parentSelect) parentSelect.value = '';
                form.hidden = false;
                form.elements.namedItem('name').focus();
            } else {
                resetAdminLocationForm(form);
            }
            return;
        }

        const action = button.dataset.locationAction;
        const id = button.dataset.locationId;
        if (!action || !id) return;
        const location = adminDeliveryLocationNodes.find(node => node.id === id);
        if (!location) return;
        if (action === 'edit') {
            const form = host.querySelector(`[data-location-form="${location.type}"]`);
            if (!form) return;
            form.dataset.editId = location.id;
            form.elements.namedItem('name').value = location.name;
            const parentSelect = form.elements.namedItem('parentId');
            if (parentSelect) parentSelect.value = location.parentId;
            form.elements.namedItem('active').checked = location.active;
            form.hidden = false;
            form.elements.namedItem('name').focus();
            return;
        }
        try {
            const api = await import('./modules/customer-auth.js');
            if (action === 'status') {
                await api.setDeliveryLocationStatus(id, !location.active);
            } else if (action === 'delete') {
                if (!window.confirm(`Delete ${location.name}? Child locations must be removed first.`)) return;
                await api.deleteDeliveryLocation(id);
            }
            await loadAdminDeliveryLocationDirectory(true);
            showToast(action === 'delete' ? 'Location deleted from the cloud.' : 'Location status updated.');
        } catch (error) {
            console.error('Unable to update the cloud location.', error);
            showToast(error.message || 'The location could not be updated.');
        }
    });
    host.addEventListener('submit', async event => {
        const form = event.target.closest('form[data-location-form]');
        if (!form) return;
        event.preventDefault();
        if (!form.reportValidity()) return;
        const type = form.dataset.locationForm;
        const location = {
            type,
            name: form.elements.namedItem('name').value.trim(),
            parentId: form.elements.namedItem('parentId')?.value || '',
            active: form.elements.namedItem('active').checked
        };
        if (form.dataset.editId) location.id = form.dataset.editId;
        const submitButton = form.querySelector('[type="submit"]');
        const isEditing = Boolean(form.dataset.editId);
        submitButton.disabled = true;
        try {
            const api = await import('./modules/customer-auth.js');
            await api.saveDeliveryLocation(location);
            await loadAdminDeliveryLocationDirectory(true);
            resetAdminLocationForm(form);
            showToast(isEditing ? 'Location updated in the cloud.' : 'Location added to the cloud.');
        } catch (error) {
            console.error('Unable to save the cloud location.', error);
            showToast(error.message || 'The location could not be saved.');
        } finally {
            submitButton.disabled = false;
        }
    });
}

function saveAdminUsers(users) {
    const linkedCustomers = users.filter(user => user.sourceCustomerId !== undefined);
    const retainedCustomerIds = new Set(linkedCustomers.map(user => String(user.sourceCustomerId)));
    const removedCustomers = adminUsers.filter(user =>
        user.sourceCustomerId !== undefined && !retainedCustomerIds.has(String(user.sourceCustomerId))
    );
    for (const user of removedCustomers) {
        const hasOrders = [...merchantActiveOrders, ...dummyPastOrders].some(order =>
            String(order.customerId) === String(user.sourceCustomerId) ||
            (user.phone && merchantPhoneKey(order.phone || '') === merchantPhoneKey(user.phone))
        );
        if (hasOrders) {
            showToast('This customer has order history and cannot be deleted. Deactivate the account instead.');
            return false;
        }
    }
    if (linkedCustomers.length || removedCustomers.length) {
        const nextCustomers = merchantCustomers
            .filter(customer => !removedCustomers.some(user => String(user.sourceCustomerId) === String(customer.id)))
            .map(customer => {
                const user = linkedCustomers.find(record => String(record.sourceCustomerId) === String(customer.id));
                return user ? {
                    ...customer,
                    name: user.name,
                    email: user.email,
                    phone: user.phone,
                    address: user.area,
                    adminStatus: user.status
                } : customer;
            });
        linkedCustomers.forEach(user => {
            if (!nextCustomers.some(customer => String(customer.id) === String(user.sourceCustomerId))) {
                nextCustomers.push({
                    id: Number(user.sourceCustomerId),
                    name: user.name,
                    email: user.email,
                    phone: user.phone,
                    address: user.area,
                    orders: 0,
                    lastOrderAt: new Date().toISOString(),
                    adminStatus: user.status,
                    demoSample: false
                });
            }
        });
        if (!saveMerchantCollection('kiryaMerchantCustomers', nextCustomers)) return false;
        merchantCustomers = nextCustomers;
    }
    try {
        localStorage.setItem(adminUsersStorageKey, JSON.stringify(users));
        adminUsers = users;
        const navCount = document.querySelector('.admin-nav-item[data-section="users"] .admin-nav-badge');
        if (navCount) navCount.textContent = String(adminUsers.length);
        return true;
    } catch (error) {
        console.error('Unable to save user records.', error);
        showToast('User changes could not be saved. Check browser storage and try again.');
        return false;
    }
}

function resetAdminUserForm() {
    const form = document.getElementById('adminUserForm');
    if (!form) return;
    form.reset();
    editingAdminUserId = null;
    document.getElementById('adminUserFormTitle').textContent = 'Register a user';
    document.getElementById('adminUserSubmit').textContent = 'Register user';
    document.getElementById('adminUserCancel').hidden = true;
    closeLegacyFormDialog(form);
}

function renderAdminUsers() {
    const knownUserContacts = new Set(adminUsers.map(user => `${user.email.toLocaleLowerCase()}|${user.phone.replace(/\s+/g, '')}`));
    const customerUsers = merchantCustomers.filter(customer =>
        !knownUserContacts.has(`${customer.email.toLocaleLowerCase()}|${customer.phone.replace(/\s+/g, '')}`)
    ).map(customer => ({
        id: `customer-${customer.id}`,
        name: customer.name,
        email: customer.email,
        phone: customer.phone,
        role: 'Customer',
        area: customer.address,
        status: customer.adminStatus || 'Active',
        sample: Boolean(customer.demoSample),
        sourceCustomerId: customer.id
    }));
    if (customerUsers.length) {
        adminUsers = [...adminUsers, ...customerUsers];
        try {
            localStorage.setItem(adminUsersStorageKey, JSON.stringify(adminUsers));
        } catch (error) {
            console.error('Unable to synchronize customer records with admin users.', error);
            showToast('Customer records could not be fully synchronized to the admin directory.');
        }
    }
    const preview = document.getElementById('adminUserList');
    const dashboardSearch = (document.getElementById('adminSearchInput')?.value || '').trim().toLocaleLowerCase();
    const dashboardFilter = document.querySelector('.admin-chip.active')?.dataset.filter || 'all';
    const previewUsers = adminUsers.filter(user => {
        const group = user.role === 'Rider' ? 'riders' : user.role === 'Vendor' ? 'merchants' :
            user.role === 'Admin' ? 'users' : user.status === 'Suspended' ? 'compliance' : 'users';
        return (!dashboardSearch || `${user.name} ${user.role} ${user.area}`.toLocaleLowerCase().includes(dashboardSearch)) &&
            (dashboardFilter === 'all' || group === dashboardFilter || user.role.toLocaleLowerCase().includes(dashboardFilter));
    });
    if (preview) {
        preview.innerHTML = previewUsers.length ? previewUsers.slice(0, 5).map(user => {
            const tone = user.role === 'Rider' ? 'green' : user.role === 'Vendor' ? 'blue' :
                user.status === 'Suspended' ? 'red' : 'amber';
            const initials = user.name.split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
            return `<div class="user-row"><div class="user-meta"><span class="user-avatar ${tone}">${escapeHtml(initials)}</span><div><strong>${escapeHtml(user.name)}</strong><small>${escapeHtml(user.role)} · ${escapeHtml(user.status)}</small></div></div></div>`;
        }).join('') : '<div class="empty-state">No matching users found.</div>';
    }

    const tableBody = document.getElementById('adminUserTableBody');
    const count = document.getElementById('adminUserCount');
    if (!tableBody || !count) return;
    const search = (document.getElementById('adminUserSearch')?.value || '').trim().toLocaleLowerCase();
    const statusFilter = document.getElementById('adminUserFilter')?.value || 'all';
    const users = adminUsers.filter(user =>
        (statusFilter === 'all' || user.status === statusFilter) &&
        `${user.name} ${user.role} ${user.email} ${user.phone} ${user.area}`.toLocaleLowerCase().includes(search)
    );
    const navCount = document.querySelector('.admin-nav-item[data-section="users"] .admin-nav-badge');
    if (navCount) navCount.textContent = String(adminUsers.length);
    tableBody.innerHTML = users.length ? users.map(user => `
        <tr>
            <td><strong>${escapeHtml(user.name)}</strong>${user.sample ? '<small class="admin-table-area">Sample user</small>' : ''}</td>
            <td>${escapeHtml(user.role)}</td>
            <td>${user.phone ? `<span>${escapeHtml(user.phone)}</span>` : ''}${user.email ? `<small class="admin-table-area">${escapeHtml(user.email)}</small>` : ''}${!user.phone && !user.email ? '—' : ''}</td>
            <td>${escapeHtml(user.area || '—')}</td>
            <td><span class="status-badge ${getStatusClass(user.status)}">${escapeHtml(user.status)}</span></td>
            <td class="admin-vendor-actions">
                <button class="mini-btn" type="button" data-user-edit="${escapeHtml(user.id)}">Edit</button>
                <button class="mini-btn" type="button" data-user-toggle="${escapeHtml(user.id)}">${user.status === 'Active' ? 'Deactivate' : 'Activate'}</button>
                <button class="mini-btn danger" type="button" data-user-delete="${escapeHtml(user.id)}">Delete</button>
            </td>
        </tr>
    `).join('') : '<tr><td colspan="6" class="empty-state">No users match this search. Register a user using the form above.</td></tr>';
}

function bindAdminUserManagement() {
    const form = document.getElementById('adminUserForm');
    const tableBody = document.getElementById('adminUserTableBody');
    if (!form || !tableBody || form.dataset.bound === 'true') return;
    form.dataset.bound = 'true';
    form.addEventListener('submit', event => {
        event.preventDefault();
        if (!form.reportValidity()) return;
        const values = Object.fromEntries(new FormData(form).entries());
        const name = String(values.name).trim();
        const email = String(values.email).trim();
        const phone = String(values.phone).trim();
        const duplicateContact = adminUsers.some(user =>
            user.id !== editingAdminUserId &&
            ((email && user.email.toLocaleLowerCase() === email.toLocaleLowerCase()) ||
                (phone && user.phone.replace(/\s+/g, '') === phone.replace(/\s+/g, '')))
        );
        if (duplicateContact) {
            showToast('A user with this email address or phone number is already registered.');
            return;
        }
        const existing = adminUsers.find(user => user.id === editingAdminUserId);
        const role = String(values.role);
        const sourceCustomerId = role === 'Customer'
            ? existing?.sourceCustomerId ?? Math.max(0, ...merchantCustomers.map(customer => Number(customer.id) || 0)) + 1
            : undefined;
        const updatedUser = {
            id: existing?.id || `user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            name,
            email,
            phone,
            role,
            area: String(values.area).trim(),
            status: String(values.status),
            sample: existing?.sample || false,
            ...(sourceCustomerId !== undefined ? { sourceCustomerId } : {})
        };
        const nextUsers = existing
            ? adminUsers.map(user => user.id === existing.id ? updatedUser : user)
            : [...adminUsers, updatedUser];
        if (!saveAdminUsers(nextUsers)) return;
        resetAdminUserForm();
        renderAdminUsers();
        showToast(existing ? 'User record updated.' : 'User registered.');
    });

    document.getElementById('adminUserCancel').addEventListener('click', resetAdminUserForm);
    document.getElementById('adminUserSearch').addEventListener('input', renderAdminUsers);
    document.getElementById('adminUserFilter').addEventListener('change', renderAdminUsers);
    tableBody.addEventListener('click', event => {
        const button = event.target.closest('button');
        if (!button) return;
        const userId = button.dataset.userEdit || button.dataset.userToggle || button.dataset.userDelete;
        const user = adminUsers.find(record => record.id === userId);
        if (!user) return;

        if (button.dataset.userEdit) {
            editingAdminUserId = user.id;
            document.getElementById('adminUserName').value = user.name;
            document.getElementById('adminUserEmail').value = user.email;
            document.getElementById('adminUserPhone').value = user.phone;
            document.getElementById('adminUserRole').value = user.role;
            document.getElementById('adminUserArea').value = user.area;
            document.getElementById('adminUserStatus').value = user.status;
            document.getElementById('adminUserFormTitle').textContent = `Edit ${user.name}`;
            document.getElementById('adminUserSubmit').textContent = 'Save changes';
            document.getElementById('adminUserCancel').hidden = false;
            openLegacyFormDialog(form);
            document.getElementById('adminUserName').focus();
            return;
        }

        if (button.dataset.userToggle) {
            const status = user.status === 'Active' ? 'Inactive' : 'Active';
            if (!saveAdminUsers(adminUsers.map(record => record.id === user.id ? { ...record, status } : record))) return;
            renderAdminUsers();
            return;
        }

        if (button.dataset.userDelete && window.confirm(`Delete ${user.name} from the user register?`)) {
            if (!saveAdminUsers(adminUsers.filter(record => record.id !== user.id))) return;
            if (editingAdminUserId === user.id) resetAdminUserForm();
            renderAdminUsers();
        }
    });
    renderAdminUsers();
}

function bindAdminStaffAccountProvisioning() {
    const form = document.getElementById('adminStaffAccountForm');
    if (!form || form.dataset.bound === 'true') return;
    form.dataset.bound = 'true';
    const roleField = document.getElementById('adminStaffRole');
    const merchantField = document.getElementById('adminStaffMerchantField');
    const merchantIdField = document.getElementById('adminStaffMerchantId');
    const syncMerchantField = () => {
        const isMerchant = roleField.value === 'merchant';
        const permissionField = document.getElementById('adminStaffPermissions');
        permissionField.hidden = roleField.value !== 'admin';
        merchantField.hidden = !isMerchant;
        merchantIdField.required = isMerchant;
        if (!isMerchant) merchantIdField.value = '';
    };
    roleField.addEventListener('change', syncMerchantField);
    syncMerchantField();
    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (!form.reportValidity()) return;

        const submitButton = document.getElementById('adminStaffSubmit');
        const status = document.getElementById('adminStaffAccountStatus');
        const fields = new FormData(form);
        submitButton.disabled = true;
        status.textContent = 'Creating staff account…';
        const finishActivity = beginAppActivity('Creating the staff account…');
        try {
            const { createStaffAccount } = await import('./modules/customer-auth.js');
            const account = await createStaffAccount({
                displayName: String(fields.get('displayName') || '').trim(),
                email: String(fields.get('email') || '').trim(),
                phoneNumber: String(fields.get('phoneNumber') || '').trim(),
                role: String(fields.get('role') || ''),
                merchantId: String(fields.get('merchantId') || '').trim(),
                permissions: roleField.value === 'admin'
                    ? fields.getAll('permissions').map(String)
                    : undefined
            });
            if (String(fields.get('role') || '') === 'merchant') await refreshAdminVendors();
            status.textContent = `${account.role} account ${account.email} is ready${account.merchantId ? ` for business ${account.merchantId}` : ''}. The staff member can choose Forgot password on the shared login page to set a password.`;
            form.reset();
            await loadStaffAccounts();
            showToast('Staff sign-in account created.');
        } catch (error) {
            console.error('Unable to create the staff account.', error);
            status.textContent = error.message || 'Staff account creation failed. Please try again.';
            showToast('Staff account was not created.');
        } finally {
            submitButton.disabled = false;
            finishActivity();
        }
    });
    loadStaffAccounts();
}

async function loadStaffAccounts() {
    const count = document.getElementById('adminUserCount');
    const tableBody = document.getElementById('adminStaffAccountTableBody');
    if (!count || !tableBody) return;
    count.textContent = 'Loading staff accounts…';
    tableBody.innerHTML = '<tr><td colspan="5" class="empty-state">Loading staff accounts…</td></tr>';
    try {
        const { listStaffAccounts } = await import('./modules/customer-auth.js');
        const result = await listStaffAccounts();
        const accounts = Array.isArray(result?.accounts) ? result.accounts : [];
        count.textContent = `${accounts.length} ${accounts.length === 1 ? 'staff account' : 'staff accounts'}`;
        tableBody.innerHTML = accounts.length ? accounts.map(account => `
            <tr>
                <td><strong>${escapeHtml(account.displayName || account.email || account.uid)}</strong>${account.email ? `<small class="admin-table-area">${escapeHtml(account.email)}</small>` : ''}</td>
                <td>${escapeHtml(account.role)}</td>
                <td>${account.phoneNumber ? `<span>${escapeHtml(account.phoneNumber)}</span>` : '—'}${account.email ? `<small class="admin-table-area">${escapeHtml(account.email)}</small>` : ''}</td>
                <td>${account.merchantId ? `<span>Business ${escapeHtml(account.merchantId)}</span>` : ''}${account.serviceArea ? `<small class="admin-table-area">${escapeHtml(account.serviceArea)}</small>` : ''}${!account.merchantId && !account.serviceArea ? '—' : ''}</td>
                <td>${account.role === 'admin' ? escapeHtml((account.permissions || []).join(', ') || 'full') : '—'}</td>
                <td><span class="status-badge ${account.status === 'active' ? 'success' : 'danger'}">${escapeHtml(account.status || 'unknown')}</span></td>
            </tr>
        `).join('') : '<tr><td colspan="6" class="empty-state">No Firebase staff accounts exist yet.</td></tr>';
    } catch (error) {
        console.error('Unable to load Firebase staff accounts.', error);
        count.textContent = 'Staff count unavailable';
        tableBody.innerHTML = '<tr><td colspan="5" class="empty-state">Staff accounts could not be loaded.</td></tr>';
    }
}

function bindAdminBusinessCatalogManagement() {
    const catalogForm = document.getElementById('adminBusinessCatalogForm');
    const activateForm = document.getElementById('adminActivateMerchantForm');
    if (!catalogForm || !activateForm || catalogForm.dataset.bound === 'true') return;
    catalogForm.dataset.bound = 'true';
    activateForm.dataset.bound = 'true';

    catalogForm.addEventListener('submit', async event => {
        event.preventDefault();
        if (!catalogForm.reportValidity()) return;
        const status = document.getElementById('adminBusinessCatalogStatus');
        const submitButton = document.getElementById('adminBusinessCatalogSubmit');
        const fields = new FormData(catalogForm);
        const lines = String(fields.get('products') || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        const products = [];
        for (const [index, line] of lines.entries()) {
            const parts = line.split('|').map(part => part.trim());
            const addonFieldIndex = parts.findIndex(part => /^add-ons?\s*:/i.test(part));
            const rawAddonField = addonFieldIndex < 0
                ? ''
                : parts.splice(addonFieldIndex).join('|').replace(/^add-ons?\s*:/i, '').trim();
            const [name, category, rawPrice, ...descriptionParts] = parts;
            const price = Number(rawPrice);
            if (!name || !category || !Number.isSafeInteger(price) || price < 1 || !descriptionParts.length) {
                status.textContent = `Catalogue line ${index + 1} must be: name | category | whole UGX price | description.`;
                return;
            }
            const addons = [];
            if (rawAddonField) {
                for (const value of rawAddonField.split(';').map(part => part.trim()).filter(Boolean)) {
                    const separator = value.lastIndexOf('=');
                    const addonName = separator < 0 ? '' : value.slice(0, separator).trim();
                    const addonPrice = Number(separator < 0 ? '' : value.slice(separator + 1).trim());
                    if (!addonName || !Number.isSafeInteger(addonPrice) || addonPrice < 1) {
                        status.textContent = `Catalogue line ${index + 1} add-ons must be: name=whole UGX price; name=whole UGX price.`;
                        return;
                    }
                    addons.push({ name: addonName, price: addonPrice });
                }
            }
            products.push({
                name,
                category,
                price,
                description: descriptionParts.join(' | '),
                addons
            });
        }
        submitButton.disabled = true;
        status.textContent = 'Saving the pending business and catalogue…';
        const finishActivity = beginAppActivity('Saving the business and menu…');
        try {
            const { saveMerchantCatalog } = await import('./modules/customer-auth.js');
            const result = await saveMerchantCatalog({
                name: String(fields.get('name') || '').trim(),
                phone: String(fields.get('phone') || '').trim(),
                category: String(fields.get('category') || ''),
                address: String(fields.get('address') || '').trim(),
                landmark: String(fields.get('landmark') || '').trim(),
                deliveryFee: Number(fields.get('deliveryFee')),
                minimumOrder: Number(fields.get('minimumOrder')),
                products
            });
            status.textContent = `Pending business saved. Business ID: ${result.merchantId}. Create its merchant sign-in, then activate ordering only after verifying the merchant and fees.`;
            document.getElementById('adminStaffRole').value = 'merchant';
            document.getElementById('adminStaffRole').dispatchEvent(new Event('change'));
            document.getElementById('adminStaffMerchantId').value = result.merchantId;
            document.getElementById('adminActivateMerchantId').value = result.merchantId;
            catalogForm.reset();
        } catch (error) {
            console.error('Unable to save the business catalogue.', error);
            status.textContent = error.message || 'The business catalogue could not be saved.';
        } finally {
            submitButton.disabled = false;
            finishActivity();
        }
    });

    activateForm.addEventListener('submit', async event => {
        event.preventDefault();
        if (!activateForm.reportValidity()) return;
        const status = document.getElementById('adminActivateMerchantStatus');
        const submitButton = document.getElementById('adminActivateMerchantSubmit');
        const merchantId = document.getElementById('adminActivateMerchantId').value.trim();
        submitButton.disabled = true;
        status.textContent = 'Checking merchant ownership and catalogue…';
        const finishActivity = beginAppActivity('Activating merchant ordering…');
        try {
            const { activateMerchantOrdering } = await import('./modules/customer-auth.js');
            await activateMerchantOrdering(merchantId);
            status.textContent = `Ordering is active for business ${merchantId}.`;
            customerCatalogVendors = [];
            await loadCustomerCatalog();
        } catch (error) {
            console.error('Unable to activate merchant ordering.', error);
            status.textContent = error.message || 'Ordering could not be activated.';
        } finally {
            submitButton.disabled = false;
            finishActivity();
        }
    });
}

function bindAdminDashboard() {
    if (!document.body.classList.contains('admin-portal-active')) return;
    if (document.body.dataset.adminDashboardBound === 'true') return;
    document.body.dataset.adminDashboardBound = 'true';
    bindAdminDashboardControls();
    const adminSearchInput = document.getElementById('adminSearchInput');
    const adminSortSelect = document.getElementById('adminSortSelect');
    const adminChips = document.querySelectorAll('.admin-chip');

    if (!adminSearchInput || !adminSortSelect || !adminChips.length) return;

    const refreshAdminDashboard = () => {
        renderAdminTable();
        renderAdminUsers();
    };

    adminSearchInput.addEventListener('input', refreshAdminDashboard);
    adminSortSelect.addEventListener('change', refreshAdminDashboard);

    adminChips.forEach((chip) => {
        chip.addEventListener('click', () => {
            adminChips.forEach((item) => item.classList.toggle('active', item === chip));
            refreshAdminDashboard();
        });
    });

    refreshAdminDashboard();
}

function bindAdminDashboardControls() {
    const range = document.getElementById('adminDashboardRange');
    const refresh = document.getElementById('adminDashboardRefresh');
    const exportButton = document.getElementById('adminDashboardExport');
    const saveFilter = document.getElementById('adminDashboardSaveFilter');
    const savedFilter = document.getElementById('adminDashboardSavedFilter');
    const auditRefresh = document.getElementById('adminAuditRefresh');
    if (!range || range.dataset.bound === 'true') return;
    range.dataset.bound = 'true';
    const refreshDashboard = () => window.renderAdminDashboard?.(adminOperationalOrders, adminOperationalRiders);
    range.addEventListener('change', () => {
        refreshDashboard();
        void loadAdminDashboardSummary(Number(range.value));
    });
    refresh?.addEventListener('click', () => void refreshAdminLiveOperations());
    exportButton?.addEventListener('click', () => window.exportAdminDashboardCsv?.());
    auditRefresh?.addEventListener('click', () => void loadAdminAudit());
    document.getElementById('adminRecentOrdersViewAll')?.addEventListener('click', () => activateAdminSection('orders'));
    document.getElementById('adminLiveAlerts')?.addEventListener('click', event => {
        const button = event.target.closest('[data-admin-alert-section]');
        if (button) activateAdminSection(button.dataset.adminAlertSection);
    });
    document.querySelectorAll('.admin-kpi[data-section]').forEach(card =>
        card.addEventListener('click', () => activateAdminSection(card.dataset.section))
    );
    saveFilter?.addEventListener('click', () => {
        const name = window.prompt('Name this dashboard filter:');
        if (!name?.trim()) return;
        const filters = JSON.parse(localStorage.getItem('kiryaAdminDashboardFilters') || '{}');
        filters[name.trim()] = { range: range.value };
        localStorage.setItem('kiryaAdminDashboardFilters', JSON.stringify(filters));
        loadSavedDashboardFilters();
        showToast('Dashboard filter saved.');
    });
    savedFilter?.addEventListener('change', () => {
        const filters = JSON.parse(localStorage.getItem('kiryaAdminDashboardFilters') || '{}');
        const selected = filters[savedFilter.value];
        if (selected?.range) {
            range.value = selected.range;
            refreshDashboard();
        }
    });
    loadSavedDashboardFilters();
    void loadAdminDashboardSummary();
    void loadAdminAudit();
}

async function loadAdminDashboardSummary(range = 7) {
    const host = document.getElementById('adminDirectoryGrid');
    if (!host) return;
    const set = (id, value) => { const element = document.getElementById(id); if (element) element.textContent = value; };
    try {
        const { getAdminDashboardSummary } = await import('./modules/customer-auth.js');
        let result = await getAdminDashboardSummary(range);
        const count = result?.counts || {};
        const summaryIsEmpty = !Object.entries(count)
            .filter(([key]) => key !== 'customerProfiles')
            .some(([, value]) => Number(value) > 0);
        if (summaryIsEmpty) {
            const api = await import('./modules/customer-auth.js');
            const [
                staffResult, merchantResult, customerResult, riderResult,
                categoryResult, locationResult, globalMenuResult,
                merchantMenuResult, payoutResult
            ] = await Promise.allSettled([
                api.listStaffAccounts(),
                api.listAdminMerchantCatalog(),
                api.listAdminCustomerRecords(),
                api.listAdminOperationalRiders(),
                api.listAdminCategories(),
                api.listAdminDeliveryLocations(),
                api.listAdminGlobalMenuItems(),
                api.listAdminMerchantMenu(),
                api.listAdminStaffPayoutRequests()
            ]);
            const value = settled => settled.status === 'fulfilled' ? settled.value : null;
            const staff = value(staffResult)?.accounts || [];
            const merchants = value(merchantResult) || [];
            const customers = value(customerResult)?.customers || [];
            const riders = value(riderResult) || [];
            const categories = value(categoryResult) || [];
            const locations = value(locationResult) || [];
            const globalMenu = value(globalMenuResult)?.items || [];
            const merchantMenuValue = value(merchantMenuResult);
            const merchantMenu = Array.isArray(merchantMenuValue)
                ? merchantMenuValue
                : merchantMenuValue?.items || [];
            const payoutValue = value(payoutResult);
            const payouts = payoutValue?.requests || payoutValue?.records || [];
            result = {
                counts: {
                    staff: staff.length,
                    admins: staff.filter(item => item.role === 'admin').length,
                    riders: staff.filter(item => item.role === 'rider').length,
                    merchants: merchants.length,
                    activeMerchants: merchants.filter(item => item.status === 'active').length,
                    pendingMerchants: merchants.filter(item => item.status === 'pending').length,
                    pendingMerchants: merchants.filter(item => item.status === 'pending').length,
                    customers: customers.length,
                    onlineRiders: riders.filter(item => item.availability === 'online').length,
                    verifiedRiders: riders.filter(item => item.verificationStatus === 'verified').length,
                    businessCategories: categories.filter(item => item.kind === 'business').length,
                    activeBusinessCategories: categories.filter(item => item.kind === 'business' && item.active === true).length,
                    menuCategories: categories.filter(item => item.kind === 'cuisine').length,
                    activeMenuCategories: categories.filter(item => item.kind === 'cuisine' && item.active === true).length,
                    locations: locations.length,
                    activeLocations: locations.filter(item => item.active === true).length,
                    globalMenu: globalMenu.length,
                    activeGlobalMenu: globalMenu.filter(item => item.active === true).length,
                    merchantMenu: merchantMenu.length,
                    activeMerchantMenu: merchantMenu.filter(item => item.active === true).length,
                    payoutRequests: payouts.length,
                    pendingPayouts: payouts.filter(item =>
                        item.status === 'pending_admin_review' || item.status === 'pending'
                    ).length
                },
                generatedAt: new Date().toISOString(),
                fallback: true
            };
        }
        const fallbackCount = result?.counts || {};
        set('adminCountStaff', String(fallbackCount.staff || 0));
        set('adminCountAdmins', `${fallbackCount.admins || 0} admins`);
        set('adminCountMerchants', String(fallbackCount.merchants || 0));
        set('adminCountActiveMerchants', `${fallbackCount.activeMerchants || 0} active`);
        set('adminCountCustomers', String(fallbackCount.customers || 0));
        set('adminCountCustomerProfiles', String(fallbackCount.customerProfiles || 0));
        set('adminCountRiders', String(fallbackCount.riders || 0));
        set('adminCountOnlineRiders', `${fallbackCount.onlineRiders || 0} online`);
        set('adminCountBusinessCategories', String(fallbackCount.businessCategories || 0));
        set('adminCountActiveBusinessCategories', `${fallbackCount.activeBusinessCategories || 0} active`);
        set('adminCountMenuCategories', String(fallbackCount.menuCategories || 0));
        set('adminCountActiveMenuCategories', `${fallbackCount.activeMenuCategories || 0} active`);
        set('adminCountGlobalMenu', String(fallbackCount.globalMenu || 0));
        set('adminCountActiveGlobalMenu', `${fallbackCount.activeGlobalMenu || 0} active`);
        set('adminCountMerchantMenu', String(fallbackCount.merchantMenu || 0));
        set('adminCountActiveMerchantMenu', `${fallbackCount.activeMerchantMenu || 0} active`);
        set('adminCountLocations', String(fallbackCount.locations || 0));
        set('adminCountActiveLocations', `${fallbackCount.activeLocations || 0} active`);
        set('adminCountVerifiedRiders', String(fallbackCount.verifiedRiders || 0));
        set('adminCountPayoutRequests', String(fallbackCount.payoutRequests || 0));
        set('adminCountPendingPayouts', `${fallbackCount.pendingPayouts || 0} pending`);
        set('adminCountPendingMerchants', String(fallbackCount.pendingMerchants || 0));
        set('adminDirectoryGenerated', result?.generatedAt ? `Live · ${new Date(result.generatedAt).toLocaleTimeString('en-UG')}` : 'Live');
    } catch (error) {
        console.error('Unable to load dashboard summary.', error);
        try {
            const api = await import('./modules/customer-auth.js');
            const [staffResult, merchantResult, customerResult, riderResult, categoryResult,
                locationResult, globalMenuResult, merchantMenuResult, payoutResult] =
                await Promise.allSettled([
                    api.listStaffAccounts(),
                    api.listAdminMerchantCatalog(),
                    api.listAdminCustomerRecords(),
                    api.listAdminOperationalRiders(),
                    api.listAdminCategories(),
                    api.listAdminDeliveryLocations(),
                    api.listAdminGlobalMenuItems(),
                    api.listAdminMerchantMenu(),
                    api.listAdminStaffPayoutRequests()
                ]);
            const value = settled => settled.status === 'fulfilled' ? settled.value : null;
            const staff = value(staffResult)?.accounts || [];
            const merchants = value(merchantResult) || [];
            const customers = value(customerResult)?.customers || [];
            const riders = value(riderResult) || [];
            const categories = value(categoryResult) || [];
            const locations = value(locationResult) || [];
            const globalMenu = value(globalMenuResult)?.items || [];
            const merchantMenuValue = value(merchantMenuResult);
            const merchantMenu = Array.isArray(merchantMenuValue) ? merchantMenuValue : merchantMenuValue?.items || [];
            const payoutValue = value(payoutResult);
            const payouts = payoutValue?.requests || payoutValue?.records || [];
            const fallback = {
                staff: staff.length,
                admins: staff.filter(item => item.role === 'admin').length,
                riders: staff.filter(item => item.role === 'rider').length,
                merchants: merchants.length,
                activeMerchants: merchants.filter(item => item.status === 'active').length,
                pendingMerchants: merchants.filter(item => item.status === 'pending').length,
                customers: customers.length,
                onlineRiders: riders.filter(item => item.availability === 'online').length,
                verifiedRiders: riders.filter(item => item.verificationStatus === 'verified').length,
                businessCategories: categories.filter(item => item.kind === 'business').length,
                activeBusinessCategories: categories.filter(item => item.kind === 'business' && item.active === true).length,
                menuCategories: categories.filter(item => item.kind === 'cuisine').length,
                activeMenuCategories: categories.filter(item => item.kind === 'cuisine' && item.active === true).length,
                locations: locations.length,
                activeLocations: locations.filter(item => item.active === true).length,
                globalMenu: globalMenu.length,
                activeGlobalMenu: globalMenu.filter(item => item.active === true).length,
                merchantMenu: merchantMenu.length,
                activeMerchantMenu: merchantMenu.filter(item => item.active === true).length,
                payoutRequests: payouts.length,
                pendingPayouts: payouts.filter(item => item.status === 'pending_admin_review' || item.status === 'pending').length
            };
            set('adminCountStaff', String(fallback.staff));
            set('adminCountAdmins', `${fallback.admins} admins`);
            set('adminCountMerchants', String(fallback.merchants));
            set('adminCountActiveMerchants', `${fallback.activeMerchants} active`);
            set('adminCountCustomers', String(fallback.customers));
            set('adminCountRiders', String(fallback.riders));
            set('adminCountOnlineRiders', `${fallback.onlineRiders} online`);
            set('adminCountBusinessCategories', String(fallback.businessCategories));
            set('adminCountActiveBusinessCategories', `${fallback.activeBusinessCategories} active`);
            set('adminCountMenuCategories', String(fallback.menuCategories));
            set('adminCountActiveMenuCategories', `${fallback.activeMenuCategories} active`);
            set('adminCountGlobalMenu', String(fallback.globalMenu));
            set('adminCountActiveGlobalMenu', `${fallback.activeGlobalMenu} active`);
            set('adminCountMerchantMenu', String(fallback.merchantMenu));
            set('adminCountActiveMerchantMenu', `${fallback.activeMerchantMenu} active`);
            set('adminCountLocations', String(fallback.locations));
            set('adminCountActiveLocations', `${fallback.activeLocations} active`);
            set('adminCountVerifiedRiders', String(fallback.verifiedRiders));
            set('adminCountPayoutRequests', String(fallback.payoutRequests));
            set('adminCountPendingPayouts', `${fallback.pendingPayouts} pending`);
            set('adminCountPendingMerchants', String(fallback.pendingMerchants || 0));
            set('adminDirectoryGenerated', `Fallback · ${new Date().toLocaleTimeString('en-UG')}`);
        } catch (fallbackError) {
            console.error('Unable to load dashboard fallback counts.', fallbackError);
            host.querySelectorAll('strong').forEach(element => { element.textContent = '—'; });
            set('adminDirectoryGenerated', 'Unavailable');
        }
    }
}

function loadSavedDashboardFilters() {
    const select = document.getElementById('adminDashboardSavedFilter');
    if (!select) return;
    const filters = JSON.parse(localStorage.getItem('kiryaAdminDashboardFilters') || '{}');
    select.replaceChildren(new Option('No saved filter', ''));
    Object.keys(filters).sort().forEach(name => select.add(new Option(name, name)));
}

async function loadAdminAudit() {
    const host = document.getElementById('adminAuditHistory');
    if (!host) return;
    host.innerHTML = '<div class="admin-dashboard-empty">Loading cloud audit history…</div>';
    try {
        const { listAdminAudit } = await import('./modules/customer-auth.js');
        const result = await listAdminAudit();
        const actions = Array.isArray(result?.actions) ? result.actions : [];
        host.innerHTML = actions.length ? actions.slice(0, 20).map(action =>
            `<div class="admin-audit-row"><div><strong>${escapeHtml(action.action.replace(/_/g,' '))}</strong><small>${escapeHtml(action.target)} · ${escapeHtml(action.actorRole)} · ${action.createdAt ? new Date(action.createdAt).toLocaleString('en-UG') : 'Pending timestamp'}</small></div></div>`
        ).join('') : '<div class="admin-dashboard-empty">No administrative audit records yet.</div>';
    } catch (error) {
        console.error('Unable to load admin audit history.', error);
        host.innerHTML = `<div class="admin-dashboard-empty">${escapeHtml(error.message || 'Audit history could not be loaded.')}</div>`;
    }
}

function openShopPortal() {
    document.body.classList.add('merchant-portal-active');
    navigateMerchantView('dashboard');
    bindMerchantOrderingAvailability();
    bindMerchantLiveOrderInbox();
    setTimeout(initMerchantCharts, 300); // Delay to ensure canvas is visible
}

function bindMerchantOrderingAvailability() {
    const button = document.getElementById('merchantOrderingAvailabilityToggle');
    if (!button) return;
    if (button.dataset.bound !== 'true') {
        button.dataset.bound = 'true';
        button.addEventListener('click', async () => {
            const isOpen = button.dataset.isOpen === 'true';
            button.disabled = true;
            const finishActivity = beginAppActivity(isOpen ? 'Pausing new orders…' : 'Opening your store…');
            try {
                const { setMerchantOrderingAvailability } = await import('./modules/customer-auth.js');
                await setMerchantOrderingAvailability(!isOpen);
                showToast(!isOpen ? 'Your business is now accepting customer orders.' : 'Customer ordering is paused.');
                await refreshMerchantOrderingAvailability();
                await refreshMerchantLiveOrders();
            } catch (error) {
                console.error('Unable to change merchant ordering availability.', error);
                document.getElementById('merchantOrderingAvailabilityStatus').textContent =
                    error.message || 'Store availability could not be updated.';
                button.disabled = false;
            } finally {
                finishActivity();
            }
        });
    }
    void refreshMerchantOrderingAvailability();
}

async function refreshMerchantOrderingAvailability() {
    const button = document.getElementById('merchantOrderingAvailabilityToggle');
    const status = document.getElementById('merchantOrderingAvailabilityStatus');
    if (!button || !status) return;
    button.disabled = true;
    try {
        const { getMerchantOperationalStatus } = await import('./modules/customer-auth.js');
        const merchant = await getMerchantOperationalStatus();
        button.dataset.isOpen = String(merchant.orderingOpen);
        if (!merchant.orderingEnabled) {
            status.textContent = `${merchant.name || 'This business'} is not yet approved to accept orders. Contact an administrator after completing business verification and menu setup.`;
            button.textContent = 'Orders not approved';
            return;
        }
        status.textContent = merchant.orderingOpen
            ? `${merchant.name} is open and can receive new customer orders.`
            : `${merchant.name} is closed to new orders. Existing orders continue through the live inbox.`;
        button.textContent = merchant.orderingOpen ? 'Pause new orders' : 'Start accepting orders';
        button.disabled = false;
        const headerStatus = document.getElementById('merchantStoreStatusText');
        if (headerStatus) headerStatus.textContent = merchant.orderingOpen ? 'Open for orders' : 'Closed to orders';
    } catch (error) {
        console.error('Unable to load merchant ordering availability.', error);
        status.textContent = error.message || 'Store availability could not be loaded.';
        button.textContent = 'Store status unavailable';
    }
}

function bindMerchantLiveOrderInbox() {
    const list = document.getElementById('merchantLiveOrderList');
    const refreshButton = document.getElementById('merchantLiveOrderRefresh');
    if (!list || !refreshButton) return;

    if (list.dataset.bound !== 'true') {
        list.dataset.bound = 'true';
        list.addEventListener('click', async event => {
            const button = event.target.closest('[data-live-order-status]');
            if (!button) return;
            const { liveOrderId: orderId, liveOrderStatus: status } = button.dataset;
            if (status === 'cancelled' && !await popupConfirm('Cancel this order?', `Order ${orderId} will be cancelled.`, 'Cancel order', 'destructive')) return;

            button.disabled = true;
            const finishActivity = beginAppActivity('Updating the order…');
            try {
                const { updateMerchantOrderStatus } = await import('./modules/customer-auth.js');
                await updateMerchantOrderStatus(orderId, status);
                showToast(`Order ${orderId} updated.`);
                await refreshMerchantLiveOrders();
            } catch (error) {
                console.error('Unable to update live merchant order.', error);
                showToast(error.message || 'The order status could not be updated.');
                button.disabled = false;
            } finally {
                finishActivity();
            }
        });
        refreshButton.addEventListener('click', refreshMerchantLiveOrders);
        window.setInterval(() => {
            if (document.getElementById('shopPortalScreen')?.classList.contains('active')) {
                void refreshMerchantLiveOrders();
            }
        }, 15000);
    }

    refreshMerchantLiveOrders();
}

let merchantServerActiveOrders = [];
let merchantServerActiveOrdersLoaded = false;

function renderMerchantServerActiveOrders() {
    const list = document.getElementById('merchantActiveOrderList');
    if (!list) return;
    const query = (document.getElementById('merchantActiveOrderSearch')?.value || '').trim().toLocaleLowerCase();
    const status = document.getElementById('merchantActiveOrderFilter')?.value || 'all';
    const activeOrders = merchantServerActiveOrders.filter(order =>
        ['new', 'preparing', 'ready'].includes(order.status)
    );
    const filteredOrders = activeOrders.filter(order =>
        (status === 'all' || order.status === status) &&
        `${order.id} ${order.customerName} ${order.items?.map(item => item.name).join(' ') || ''}`
            .toLocaleLowerCase().includes(query)
    );
    const activeCount = activeOrders.length;
    const badge = document.getElementById('merchantActiveOrdersBadge');
    const navCount = document.getElementById('merchantActiveOrdersNavCount');
    const mobileBadge = document.getElementById('merchantMobileOrdersBadge');
    if (badge) badge.textContent = String(activeCount);
    if (navCount) navCount.textContent = String(activeCount);
    if (mobileBadge) {
        mobileBadge.textContent = String(activeCount);
        mobileBadge.hidden = activeCount === 0;
    }
    if (!filteredOrders.length) {
        list.innerHTML = `<div class="merchant-active-orders-empty">${query || status !== 'all' ? 'No active orders match these filters.' : 'No live orders are assigned to this business.'}</div>`;
        return;
    }
    list.innerHTML = `<div class="table-wrap merchant-record-table-wrap"><table class="merchant-record-table"><thead><tr><th>Order</th><th>Customer</th><th>Received</th><th>Items</th><th>Delivery address</th><th>Status</th><th>Total</th><th>Actions</th></tr></thead><tbody>${filteredOrders.map(order => {
        const items = formatOrderItems(order.items);
        const actions = order.status === 'new'
            ? '<span class="merchant-muted">Waiting for app admin acceptance.</span>'
            : order.status === 'preparing' && order.adminAccepted
                ? `<button class="primary" type="button" data-live-order-id="${escapeMerchantText(order.id)}" data-live-order-status="ready">Mark ready</button><button class="danger" type="button" data-live-order-id="${escapeMerchantText(order.id)}" data-live-order-status="cancelled">Cancel</button>`
                : order.status === 'preparing'
                    ? '<span class="merchant-muted">Waiting for app admin acceptance.</span>'
                    : '<span class="merchant-muted">Waiting for rider dispatch.</span>';
        const statusLabel = { new: 'New order', preparing: 'Preparing', ready: 'Ready for pickup' }[order.status];
        return `<tr data-order-id="${escapeMerchantText(order.id)}">
          <td><strong>${escapeMerchantText(order.id)}</strong></td>
          <td>${escapeMerchantText(order.customerName || 'Customer')}</td>
          <td>${escapeMerchantText(order.createdAt ? new Date(order.createdAt).toLocaleString() : '—')}</td>
          <td>${items || 'No order items recorded'}</td>
          <td>${escapeMerchantText(order.deliveryAddress || 'Delivery address unavailable')}</td>
          <td><span class="merchant-status-pill ${order.status === 'ready' ? 'delivered' : 'pending'}">${escapeMerchantText(statusLabel)}</span><small>${escapeMerchantText(getOrderQueueProjection(order.status).queueLabel)} · ${escapeMerchantText(getOrderQueueProjection(order.status).nextAction)}</small></td>
          <td>${formatMerchantCurrency(order.total)}</td>
          <td><div class="merchant-active-order-actions">${actions}</div></td>
        </tr>`;
    }).join('')}</tbody></table></div>`;
}

async function refreshMerchantServerActiveOrders() {
    const list = document.getElementById('merchantActiveOrderList');
    if (!list) return;
    list.textContent = 'Loading live orders…';
    try {
        const { listMerchantOrders } = await import('./modules/customer-auth.js');
        merchantServerActiveOrders = await listMerchantOrders();
        merchantServerActiveOrdersLoaded = true;
        renderMerchantServerActiveOrders();
    } catch (error) {
        console.error('Unable to load merchant active orders.', error);
        list.innerHTML = `<div class="merchant-active-orders-empty">${escapeMerchantText(error.message || 'Live orders could not be loaded.')}</div>`;
    }
}

async function refreshMerchantLiveOrders() {
    const list = document.getElementById('merchantLiveOrderList');
    const refreshButton = document.getElementById('merchantLiveOrderRefresh');
    if (!list) return;
    if (refreshButton) refreshButton.disabled = true;
    list.textContent = 'Loading live orders…';
    try {
        const { listMerchantOrders } = await import('./modules/customer-auth.js');
        const orders = await listMerchantOrders();
        renderMerchantLiveDashboard(orders);
        observeNewOrderArrivals('merchant', orders);
        const activeOrderCount = orders.filter(order => ['new', 'preparing', 'ready'].includes(order.status)).length;
        const activeOrdersBadge = document.getElementById('merchantMobileOrdersBadge');
        if (activeOrdersBadge) {
            activeOrdersBadge.textContent = String(activeOrderCount);
            activeOrdersBadge.hidden = activeOrderCount === 0;
        }

        const sidebarOrdersCount = document.getElementById('merchantActiveOrdersNavCount');
        if (sidebarOrdersCount) sidebarOrdersCount.textContent = String(activeOrderCount);
        if (!orders.length) {
            list.textContent = 'No live orders are assigned to this business.';
            return;
        }
        list.innerHTML = orders.map(order => {
            const items = formatOrderItems(order.items);
            const actions = order.status === 'new'
                ? '<span class="merchant-muted">Waiting for app admin acceptance.</span>'
                : order.status === 'preparing' && order.adminAccepted
                    ? `<button class="mini-btn" type="button" data-live-order-id="${escapeMerchantText(order.id)}" data-live-order-status="ready">Mark ready</button><button class="mini-btn danger" type="button" data-live-order-id="${escapeMerchantText(order.id)}" data-live-order-status="cancelled">Cancel</button>`
                    : order.status === 'preparing'
                        ? '<span class="merchant-muted">Waiting for app admin acceptance.</span>'
                        : '';
            return `<article class="merchant-active-order-card">
              <div class="merchant-active-order-heading"><strong>${escapeMerchantText(order.id)} · ${escapeMerchantText(order.customerName || 'Customer')}</strong><span>${escapeMerchantText(order.status)}</span></div>
              <p>${items}</p>
              <p><strong>Total:</strong> ${formatMerchantCurrency(order.total)} · Cash on delivery</p>
              <p><strong>Contact:</strong> ${escapeMerchantText(order.contactPhone)}</p>
              <p><strong>Deliver to:</strong> ${escapeMerchantText(order.deliveryAddress)}</p>
              ${order.notes ? `<p><strong>Instructions:</strong> ${escapeMerchantText(order.notes)}</p>` : ''}
              ${order.needsCutlery ? '<p>Cutlery requested</p>' : ''}
              ${order.createdAt ? `<p>Received ${escapeMerchantText(new Date(order.createdAt).toLocaleString())}</p>` : ''}
              <div class="merchant-active-order-actions">${actions || 'No further merchant action is available.'}</div>
            </article>`;
        }).join('');
    } catch (error) {
        console.error('Unable to load live merchant orders.', error);
        list.innerHTML = `<p class="merchant-marketplace-empty">${escapeMerchantText(error.message || 'Live orders are temporarily unavailable.')}</p>`;
    } finally {
        if (refreshButton) refreshButton.disabled = false;
    }
}

function renderAdminGlobalMenuSection() {
    const host = document.getElementById('adminGlobalMenuSectionHost');
    if (!host || host.dataset.generated === 'true') return;
    host.innerHTML = `
      <div class="admin-section" data-section="globalMenu">
        <div class="dashboard-card admin-category-card">
          <div class="section-header admin-category-header">
            <div><h3>Global menu catalog</h3><p>Manage reusable menu items that merchants can select and price for their own store.</p></div>
            <div class="admin-category-header-actions">
              <span class="tiny-pill" id="adminGlobalMenuCount">Loading…</span>
              <button class="mini-btn" type="button" data-global-menu-add>+ Add menu item</button>
            </div>
          </div>
          <form class="admin-vendor-form admin-category-form" data-global-menu-form hidden>
            <div class="admin-vendor-form-grid">
              <label>Item name<input name="name" type="text" maxlength="160" required></label>
              <label>Menu category<select name="category" required><option value="">Choose category</option></select></label>
              <label>Suggested price (UGX)<input name="suggestedPrice" type="number" min="0" max="100000000" step="1" value="0"></label>
              <label class="global-menu-photo-field">Menu photo
                <input name="photo" type="file" accept="image/jpeg,image/png,image/webp">
                <small>JPEG, PNG, or WebP. Images larger than 1 MB are compressed automatically.</small>
              </label>
              <div class="global-menu-photo-preview" data-global-menu-photo-preview aria-live="polite">
                <span>Upload preview</span>
              </div>
              <label class="admin-vendor-checkbox"><input name="active" type="checkbox" checked> Available for merchants</label>
              <label class="admin-product-full-row">Description<textarea name="description" rows="3" maxlength="500"></textarea></label>
              <label class="admin-product-full-row">Modifiers / add-ons<textarea name="addons" rows="3" maxlength="1000" placeholder="Fries=3000; Cheese=2000"></textarea></label>
            </div>
            <div class="admin-vendor-form-actions">
              <button class="ghost-btn" type="button" data-global-menu-cancel>Cancel</button>
              <button class="merchant-button-primary" type="submit">Save global item</button>
            </div>
          </form>
          <div class="table-wrap admin-category-table-wrap">
            <table class="admin-table admin-category-table">
              <thead><tr><th>Picture</th><th>Menu item</th><th>Category</th><th>Suggested price</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody data-global-menu-table aria-live="polite"><tr><td colspan="6" class="empty-state">Loading global menu items…</td></tr></tbody>
            </table>
          </div>
        </div>
      </div>`;
    host.dataset.generated = 'true';
}

async function refreshAdminGlobalMenu() {
    const body = document.querySelector('[data-global-menu-table]');
    if (body) body.innerHTML = '<tr><td colspan="6" class="empty-state">Loading global menu items…</td></tr>';
    try {
        const api = await import('./modules/customer-auth.js');
        let timeoutId;
        const result = await Promise.race([
            api.listAdminGlobalMenuItems(),
            new Promise((_, reject) => {
                timeoutId = window.setTimeout(
                    () => reject(new Error('Global menu loading timed out. Refresh or sign in again.')),
                    20000
                );
            })
        ]).finally(() => window.clearTimeout(timeoutId));
        globalMenuItems = Array.isArray(result.items) ? result.items : [];
        const count = document.getElementById('adminGlobalMenuCount');
        if (count) count.textContent = `${globalMenuItems.filter(item => item.active).length} active · ${globalMenuItems.length} total`;
        const navBadge = document.querySelector('.admin-nav-item[data-section="globalMenu"] .admin-nav-badge');
        if (navBadge) navBadge.textContent = String(globalMenuItems.filter(item => item.active).length);
        if (body) body.innerHTML = globalMenuItems.length ? globalMenuItems.map(item => `
          <tr>
            <td>${item.image ? `<img class="admin-category-table-image" src="${escapeHtml(item.image)}" alt="${escapeHtml(item.name)}" loading="lazy">` : escapeHtml(item.emoji || '🍽️')}</td>
            <td><strong>${escapeHtml(item.name)}</strong><small class="admin-table-area">${escapeHtml(item.description || '')}</small></td>
            <td>${escapeHtml(item.category)}</td>
            <td>${formatMerchantCurrency(Number(item.suggestedPrice) || 0)}</td>
            <td><span class="status-badge ${item.active ? 'success' : 'danger'}">${item.active ? 'Active' : 'Inactive'}</span></td>
            <td class="admin-category-actions">
              <button class="mini-btn" type="button" data-global-menu-action="edit" data-global-menu-id="${escapeHtml(item.id)}">Edit</button>
              <button class="mini-btn ${item.active ? 'danger' : ''}" type="button" data-global-menu-action="status" data-global-menu-id="${escapeHtml(item.id)}">${item.active ? 'Deactivate' : 'Activate'}</button>
              <button class="mini-btn danger" type="button" data-global-menu-action="delete" data-global-menu-id="${escapeHtml(item.id)}">Delete</button>
            </td>
          </tr>`).join('') : '<tr><td colspan="6" class="empty-state">No global menu items yet.</td></tr>';
        return true;
    } catch (error) {
        if (body) body.innerHTML = `<tr><td colspan="6" class="empty-state">${escapeHtml(error.message || 'Global menu items could not be loaded.')}</td></tr>`;
        const count = document.getElementById('adminGlobalMenuCount');
        if (count) count.textContent = 'Unable to load';
        return false;
    }
}

function populateGlobalMenuCategorySelect(form) {
    const select = form?.elements.namedItem('category');
    if (!(select instanceof HTMLSelectElement)) return;
    select.replaceChildren(new Option('Choose category', ''));
    customerCategories.filter(category => category.kind === 'cuisine').forEach(category => {
        select.add(new Option(category.name, category.name));
    });

    const label = select.closest('label');
    label?.querySelector('.global-menu-category-picker')?.remove();
    select.hidden = true;
    const picker = document.createElement('div');
    picker.className = 'global-menu-category-picker';
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'global-menu-category-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    const menu = document.createElement('div');
    menu.className = 'global-menu-category-menu';
    menu.setAttribute('role', 'listbox');
    menu.hidden = true;

    const renderTrigger = () => {
        const category = customerCategories.find(item =>
            item.kind === 'cuisine' && item.name === select.value
        );
        trigger.replaceChildren();
        if (category) {
            const source = getProductPhotoSource(category.image);
            if (source) {
                const image = document.createElement('img');
                image.src = source;
                image.alt = '';
                trigger.appendChild(image);
            }
        }
        const text = document.createElement('span');
        text.textContent = category?.name || 'Choose category';
        trigger.appendChild(text);
    };

    const categories = customerCategories.filter(category => category.kind === 'cuisine');
    categories.forEach(category => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'global-menu-category-option';
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', String(category.name === select.value));
        const source = getProductPhotoSource(category.image);
        if (source) {
            const image = document.createElement('img');
            image.src = source;
            image.alt = '';
            item.appendChild(image);
        }
        const text = document.createElement('span');
        text.textContent = category.name;
        item.appendChild(text);
        item.addEventListener('click', () => {
            select.value = category.name;
            menu.hidden = true;
            trigger.setAttribute('aria-expanded', 'false');
            menu.querySelectorAll('[role="option"]').forEach(option =>
                option.setAttribute('aria-selected', 'false')
            );
            item.setAttribute('aria-selected', 'true');
            renderTrigger();
            select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        menu.appendChild(item);
    });

    trigger.addEventListener('click', () => {
        menu.hidden = !menu.hidden;
        trigger.setAttribute('aria-expanded', String(!menu.hidden));
    });
    select.addEventListener('change', renderTrigger);
    renderTrigger();
    picker.append(trigger, menu);
    label?.appendChild(picker);
}

function updateGlobalMenuPhotoPreview(form, source = '') {
    const preview = form.querySelector('[data-global-menu-photo-preview]');
    if (!preview) return;
    preview.replaceChildren();
    if (!source) {
        const placeholder = document.createElement('span');
        placeholder.textContent = 'Upload preview';
        preview.appendChild(placeholder);
        return;
    }
    const image = document.createElement('img');
    image.src = source;
    image.alt = 'Global menu item preview';
    preview.appendChild(image);
}

function parseGlobalMenuAddons(value) {
    return String(value || '').split(';').map(part => part.trim()).filter(Boolean).map(part => {
        const separator = part.lastIndexOf('=');
        return {
            name: separator >= 0 ? part.slice(0, separator).trim() : part,
            price: separator >= 0 ? Number(part.slice(separator + 1).trim()) : 0,
            required: false
        };
    }).filter(addon => addon.name && Number.isSafeInteger(addon.price) && addon.price >= 0);
}

function bindAdminGlobalMenuManagement() {
    const host = document.getElementById('adminGlobalMenuSectionHost');
    if (!host || host.dataset.bound === 'true') return;
    host.dataset.bound = 'true';
    host.addEventListener('change', async event => {
        if (event.target.name !== 'photo') return;
        const form = event.target.closest('form[data-global-menu-form]');
        const file = event.target.files?.[0];
        if (!form) return;
        if (!file) {
            form.dataset.photoDataUrl = '';
            updateGlobalMenuPhotoPreview(form);
            return;
        }
        try {
            const compressed = await prepareImageForUpload(file, {
                forceResize: true,
                aspectRatio: 4 / 3,
                maxDimension: 1080,
                targetBytes: 900_000
            });
            const dataUrl = await readImageAsDataUrl(compressed);
            form.dataset.photoDataUrl = dataUrl;
            updateGlobalMenuPhotoPreview(form, dataUrl);
            showToast(compressed.size < file.size
                ? `Photo compressed to ${Math.max(1, Math.round(compressed.size / 1024))} KB.`
                : 'Photo ready to upload.');
        } catch (error) {
            event.target.value = '';
            form.dataset.photoDataUrl = '';
            updateGlobalMenuPhotoPreview(form);
            showToast(error.message || 'The menu photo could not be prepared.');
        }
    });
    host.addEventListener('click', async event => {
        const button = event.target.closest('button');
        if (!button) return;
        const form = host.querySelector('[data-global-menu-form]');
        if (button.hasAttribute('data-global-menu-add')) {
            form.reset();
            form.dataset.editId = '';
            form.dataset.photoDataUrl = '';
            form.elements.namedItem('active').checked = true;
            populateGlobalMenuCategorySelect(form);
            updateGlobalMenuPhotoPreview(form);
            form.hidden = false;
            form.elements.namedItem('name').focus();
            return;
        }
        if (button.hasAttribute('data-global-menu-cancel')) {
            form.reset();
            form.dataset.editId = '';
            form.dataset.photoDataUrl = '';
            form.hidden = true;
            updateGlobalMenuPhotoPreview(form);
            return;
        }
        const action = button.dataset.globalMenuAction;
        const id = button.dataset.globalMenuId;
        const item = globalMenuItems.find(entry => entry.id === id);
        if (!action || !item) return;
        if (action === 'edit') {
            form.dataset.editId = item.id;
            populateGlobalMenuCategorySelect(form);
            form.elements.namedItem('name').value = item.name;
            form.elements.namedItem('category').value = item.category;
            form.elements.namedItem('category').dispatchEvent(new Event('change', { bubbles: true }));
            form.elements.namedItem('suggestedPrice').value = item.suggestedPrice || 0;
            form.dataset.photoDataUrl = '';
            form.elements.namedItem('description').value = item.description || '';
            form.elements.namedItem('addons').value = (item.addons || []).map(addon => `${addon.name}=${addon.price}`).join('; ');
            form.elements.namedItem('active').checked = item.active;
            updateGlobalMenuPhotoPreview(form, getProductPhotoSource(item.image));
            form.hidden = false;
            return;
        }
        try {
            const api = await import('./modules/customer-auth.js');
            if (action === 'status') await api.setAdminGlobalMenuItemStatus(id, !item.active);
            if (action === 'delete') {
                if (!window.confirm(`Delete ${item.name} from the global menu catalog?`)) return;
                await api.deleteAdminGlobalMenuItem(id);
            }
            await refreshAdminGlobalMenu();
            showToast(action === 'delete' ? 'Global menu item deleted.' : 'Global menu item status updated.');
        } catch (error) {
            showToast(error.message || 'Global menu item could not be updated.');
        }
    });
    host.addEventListener('submit', async event => {
        const form = event.target.closest('form[data-global-menu-form]');
        if (!form) return;
        event.preventDefault();
        if (!form.reportValidity()) return;
        const payload = {
            id: form.dataset.editId || '',
            name: form.elements.namedItem('name').value.trim(),
            category: form.elements.namedItem('category').value,
            suggestedPrice: Number(form.elements.namedItem('suggestedPrice').value),
            image: form.dataset.editId
                ? (globalMenuItems.find(item => item.id === form.dataset.editId)?.image || '')
                : '',
            photoDataUrl: form.dataset.photoDataUrl || '',
            emoji: '🍽️',
            description: form.elements.namedItem('description').value.trim(),
            addons: parseGlobalMenuAddons(form.elements.namedItem('addons').value),
            active: form.elements.namedItem('active').checked
        };
        const submitButton = form.querySelector('[type="submit"]');
        submitButton.disabled = true;
        try {
            await (await import('./modules/customer-auth.js')).saveAdminGlobalMenuItem(payload);
            await refreshAdminGlobalMenu();
            form.reset();
            form.dataset.editId = '';
            form.dataset.photoDataUrl = '';
            form.hidden = true;
            updateGlobalMenuPhotoPreview(form);
            showToast('Global menu item saved.');
        } catch (error) {
            showToast(error.message || 'Global menu item could not be saved.');
        } finally {
            submitButton.disabled = false;
        }
    });
}

function renderAdminNav() {
    const nav = document.getElementById('adminSidebarNav');
    if (!nav) return;

    renderAdminLocationSections();
    bindAdminLocationManagement();
    renderAdminCategorySection();
    bindAdminCategoryManagement();
    renderAdminMenuCategorySection();
    bindAdminMenuCategoryManagement();
    renderAdminGlobalMenuSection();
    bindAdminGlobalMenuManagement();
    const activeSection = document.querySelector('.admin-nav-item.active')?.dataset.section || 'overview';
    let lastGroup = '';
    nav.innerHTML = adminNavConfig.map(({ group, section, label, icon, count }) => {
        const heading = group !== lastGroup
            ? `<div class="admin-nav-heading">${escapeHtml(group)}</div>`
            : '';
        lastGroup = group;
        return `${heading}<button class="admin-nav-item ${section === activeSection ? 'active' : ''}" data-section="${section}" type="button">
            <span class="admin-nav-label"><span class="admin-nav-icon">${icon}</span><span class="admin-nav-text">${escapeHtml(label)}</span>${section === 'orders' ? '<small class="admin-nav-order-number" id="adminSidebarLatestOrder"></small>' : ''}</span>
            ${count() === null ? '' : `<span class="admin-nav-badge">${count()}</span>`}
        </button>`;
    }).join('');
    const moreNav = document.getElementById('adminMobileMoreNav');
    if (moreNav) {
        const primarySections = new Set(['overview', 'orders', 'merchants', 'riders']);
        moreNav.innerHTML = adminNavConfig.filter(item => !primarySections.has(item.section)).map(({ section, label, icon }) => `
          <button class="admin-nav-item" data-section="${section}" type="button">
            <span class="admin-nav-label"><span class="admin-nav-icon">${icon}</span><span class="admin-nav-text">${escapeHtml(label)}</span></span>
          </button>`).join('');
    }
    nav.querySelectorAll('.admin-nav-item').forEach(button => {
        const label = button.querySelector('.admin-nav-label')?.textContent.trim();
        if (label) button.title = label;
    });

    bindAdminSectionNavigation();
}

function closeAdminMobileMore() {
    const sheet = document.getElementById('adminMobileMoreSheet');
    const backdrop = document.getElementById('adminMobileMoreBackdrop');
    const toggle = document.getElementById('adminMobileMoreToggle');
    if (!sheet || !backdrop || !toggle) return;
    sheet.hidden = true;
    backdrop.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
}

function openAdminMobileMore() {
    const sheet = document.getElementById('adminMobileMoreSheet');
    const backdrop = document.getElementById('adminMobileMoreBackdrop');
    const toggle = document.getElementById('adminMobileMoreToggle');
    if (!sheet || !backdrop || !toggle) return;
    sheet.hidden = false;
    backdrop.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    sheet.querySelector('[data-section]')?.focus();
}

function activateAdminSection(sectionName) {
    if (!adminNavConfig.some(item => item.section === sectionName)) return;
    rememberLastScreen('admin', { section: sectionName });
    document.querySelectorAll('.admin-section').forEach(section => {
        section.classList.toggle('active', section.dataset.section === sectionName);
    });
    document.querySelectorAll('#adminSidebarNav [data-section], #adminMobileMoreNav [data-section]').forEach(item => {
        item.classList.toggle('active', item.dataset.section === sectionName);
    });
    document.querySelectorAll('#adminMobileBottomNav [data-admin-mobile-section]').forEach(item => {
        const active = item.dataset.adminMobileSection === sectionName;
        item.classList.toggle('active', active);
        if (active) item.setAttribute('aria-current', 'page');
        else item.removeAttribute('aria-current');
    });
    const moreToggle = document.getElementById('adminMobileMoreToggle');
    const isPrimary = ['overview', 'orders', 'merchants', 'riders'].includes(sectionName);
    moreToggle?.classList.toggle('active', !isPrimary);
    closeAdminMobileMore();

    if (sectionName === 'merchants') {
        bindAdminVendorManagement();
        renderAdminVendors();
    }
    if (sectionName === 'orders' || sectionName === 'overview') void refreshAdminLiveOperations();
    if (sectionName === 'riders') {
        bindAdminRiderManagement();
        renderAdminRiderReview();
    }
    if (sectionName === 'products') {
        if (!adminVendors.length) {
            void refreshAdminVendors().finally(() => refreshAdminMerchantMenu());
        } else {
            void refreshAdminMerchantMenu();
        }
    }
    if (sectionName === 'deliveries') renderAdminDeliveries();
    if (sectionName.startsWith('location')) {
        loadAdminDeliveryLocationDirectory().catch(error => {
            console.error('Unable to load the admin delivery location directory.', error);
            showToast(error.message || 'Delivery locations could not be loaded.');
        });
    }
    if (sectionName === 'categories') {
        loadAdminCategoryDirectory().catch(error => {
            console.error('Unable to load admin categories.', error);
            showToast(error.message || 'Categories could not be loaded.');
        });
    }
    if (sectionName === 'menuCategories') {
        loadAdminCategoryDirectory().then(() => renderAdminMenuCategoryTable()).catch(error => {
            console.error('Unable to load menu categories.', error);
            showToast(error.message || 'Menu categories could not be loaded.');
        });
    }
    if (sectionName === 'globalMenu') {
        void refreshAdminGlobalMenu();
    }
}

function bindAdminSectionNavigation() {
    const sidebar = document.getElementById('adminSidebarNav');
    const moreNav = document.getElementById('adminMobileMoreNav');
    const mobileNav = document.getElementById('adminMobileBottomNav');
    if (!sidebar) return;

    const bindSectionRoot = root => {
        if (!root || root.dataset.bound === 'true') return;
        root.dataset.bound = 'true';
        root.addEventListener('click', event => {
            const sectionButton = event.target.closest('[data-section], [data-admin-mobile-section]');
            const sectionName = sectionButton?.dataset.section || sectionButton?.dataset.adminMobileSection;
            if (sectionName) activateAdminSection(sectionName);
        });
    };
    bindSectionRoot(sidebar);
    bindSectionRoot(moreNav);
    bindSectionRoot(mobileNav);

    const toggle = document.getElementById('adminMobileMoreToggle');
    const backdrop = document.getElementById('adminMobileMoreBackdrop');
    const sheet = document.getElementById('adminMobileMoreSheet');
    if (toggle && toggle.dataset.bound !== 'true') {
        toggle.dataset.bound = 'true';
        toggle.addEventListener('click', openAdminMobileMore);
        document.querySelector('[data-admin-more-close]')?.addEventListener('click', closeAdminMobileMore);
        backdrop?.addEventListener('click', closeAdminMobileMore);
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && sheet && !sheet.hidden) {
                closeAdminMobileMore();
                toggle.focus();
            }
        });
    }
}

function setupAdminMobileSidebar() {
    const toggleButton = document.getElementById('adminMobileNavToggle');
    const backdrop = document.getElementById('adminSidebarBackdrop');
    const adminShell = document.querySelector('.admin-shell');
    const collapseButton = document.getElementById('adminSidebarCollapse');

    if (!toggleButton || !backdrop || !adminShell) return;

    if (collapseButton) {
        try {
            if (localStorage.getItem('kiryaAdminSidebarCollapsed') === 'true') {
                adminShell.classList.add('admin-sidebar-collapsed');
                collapseButton.setAttribute('aria-expanded', 'false');
                collapseButton.setAttribute('aria-label', 'Expand admin sidebar');
                collapseButton.title = 'Expand sidebar';
                collapseButton.textContent = '›';
            }
        } catch (error) {
            console.warn('Unable to restore admin sidebar preference.', error);
        }
        collapseButton.addEventListener('click', () => {
            const collapsed = adminShell.classList.toggle('admin-sidebar-collapsed');
            collapseButton.setAttribute('aria-expanded', String(!collapsed));
            collapseButton.setAttribute('aria-label', collapsed ? 'Expand admin sidebar' : 'Collapse admin sidebar');
            collapseButton.title = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
            collapseButton.textContent = collapsed ? '›' : '‹';
            try {
                localStorage.setItem('kiryaAdminSidebarCollapsed', String(collapsed));
            } catch (error) {
                console.warn('Unable to save admin sidebar preference.', error);
            }
        });
    }

    toggleButton.addEventListener('click', () => {
        const isOpen = adminShell.classList.toggle('sidebar-open');
        backdrop.classList.toggle('active', isOpen);
        toggleButton.setAttribute('aria-expanded', String(isOpen));
    });

    backdrop.addEventListener('click', () => {
        adminShell.classList.remove('sidebar-open');
        backdrop.classList.remove('active');
        toggleButton.setAttribute('aria-expanded', 'false');
    });
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        adminShell.classList.remove('sidebar-open');
        backdrop.classList.remove('active');
        toggleButton.setAttribute('aria-expanded', 'false');
    });
}

function setupGlobalNavigation() {
    document.querySelectorAll('.nav-item').forEach(item => {
        const span = item.querySelector('span');
        if (!span) return;
        const roleApp = item.dataset.roleApp;
        item.addEventListener('click', () => {
            if (roleApp === 'home') {
                document.getElementById('contentSearchScreen').classList.remove('active');
                showDeliveryHome();
            }
            else if (roleApp === 'discover') openContentSearch();
            else if (roleApp === 'orders') openCustomerOrders();
            else if (roleApp === 'cart') openCart();
            else if (roleApp === 'profile') openProfile();
        });
    });
}

function setCustomerBottomNavActive(roleApp) {
    document.querySelectorAll('#customerBottomNav .nav-item').forEach(item => {
        const active = item.dataset.roleApp === roleApp;
        item.classList.toggle('active', active);
        if (active) item.setAttribute('aria-current', 'page');
        else item.removeAttribute('aria-current');
    });
}

document.getElementById('profileSignInBtn')?.addEventListener('click', () => {
    closeProfile();
    setSignupMode(false);
    showLoginForRole(null, 'Sign in or create a customer account. Staff accounts open their assigned workspace automatically.');
});
function setupCustomerDesktopSidebar() {
    const collapseButton = document.getElementById('customerSidebarCollapse');
    if (!collapseButton) return;
    try {
        if (localStorage.getItem('kiryaCustomerSidebarCollapsed') === 'true') {
            document.body.classList.add('customer-nav-collapsed');
            collapseButton.setAttribute('aria-expanded', 'false');
            collapseButton.setAttribute('aria-label', 'Expand customer sidebar');
            collapseButton.title = 'Expand sidebar';
            collapseButton.textContent = '›';
        }
    } catch (error) {
        console.warn('Unable to restore customer sidebar preference.', error);
    }
    collapseButton.addEventListener('click', () => {
        const collapsed = document.body.classList.toggle('customer-nav-collapsed');
        collapseButton.setAttribute('aria-expanded', String(!collapsed));
        collapseButton.setAttribute('aria-label', collapsed ? 'Expand customer sidebar' : 'Collapse customer sidebar');
        collapseButton.title = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
        collapseButton.textContent = collapsed ? '›' : '‹';
        try {
            localStorage.setItem('kiryaCustomerSidebarCollapsed', String(collapsed));
        } catch (error) {
            console.warn('Unable to save customer sidebar preference.', error);
        }
    });
}
setupCustomerDesktopSidebar();
setupAdminMobileSidebar();
setupGlobalNavigation();
document.querySelectorAll('[data-auth-sign-out]').forEach(button => {
    button.addEventListener('click', async () => {
        const confirmed = await popupConfirm(
            'Sign out of Ingofood?',
            'Your current session will end. Unsynced offline changes may remain queued on this device.',
            'Sign out',
            'warning'
        );
        if (!confirmed) return;
        button.disabled = true;
        const finishActivity = beginAppActivity('Signing out securely…');
        try {
            const { signOutCurrentUser } = await import('./modules/customer-auth.js');
            await signOutCurrentUser();
            showToast('Signed out successfully.', 'success');
            window.setTimeout(() => window.location.reload(), 650);
        } catch (error) {
            console.error('Unable to sign out.', error);
            showToast(error.message || 'Sign out failed. Please try again.', 'error');
            button.disabled = false;
        } finally {
            finishActivity();
        }
    });
});
document.getElementById('adminMarketplaceRequests')?.addEventListener('click', event => {
    const button = event.target.closest('[data-marketplace-review]');
    if (button) reviewMarketplaceRequest(button.dataset.marketplaceId, button.dataset.marketplaceReview);
});
document.getElementById('adminMarketplacePayouts')?.addEventListener('click', event => {
    const button = event.target.closest('[data-marketplace-payout]');
    if (button) recordMarketplacePayout(button.dataset.marketplacePayout);
});

const sideMenuOverlay = document.getElementById('sideMenuOverlay');
if(sideMenuOverlay) sideMenuOverlay.addEventListener('click', closeProfile);

if(profileBackBtn) {
    profileBackBtn.addEventListener('click', () => {
        closeProfile();
    });
}

const profileEditPhoneBtn = document.getElementById('profileEditPhoneBtn');
if(profileEditPhoneBtn) {
    profileEditPhoneBtn.addEventListener('click', () => {
        const userPhoneScreen = document.getElementById('userPhoneScreen');
        if(userPhoneScreen) {
             // Reuse the existing phone screen logic to populate fields
             document.getElementById('checkoutUserPhoneSection').click();
        }
    });
}

// --- Rider operations ---
/* Rider Dashboard Logic */
let isRiderOnline = false;
let riderMap;
let riderLocationWatchId = null;
let riderLocationMarker = null;
let riderMarkerAnimationFrame = null;
let riderPickupMarker = null;
let riderPickupRouteLayer = null;
let riderPickupRouteController = null;
let riderPickupLastRouteOrigin = null;
let riderPickupLastRouteDestination = null;
let riderPickupLastRouteAt = 0;
let riderPickupRouteRequestId = 0;
let riderOrderTimer;
let riderPollTimer;
let riderCurrentStep = 0; // 0: Idle, 1: Pickup, 2: Dropoff
let riderSelectedPartnerId = null;
let riderPendingOfferId = null;
let riderWorkspaceInitialized = false;
let riderRenderedDeliveryKey = null;
const marketplaceDeliveryMarkers = new Map();
const marketplaceDestinationMarkers = new Map();
const marketplaceRouteLines = new Map();
let merchantRiderTrackingMap = null;
let merchantRiderTrackingMarkers = new Map();
let merchantPickupMap = null;
let merchantPickupMarker = null;
let merchantTrackingStoreMarker = null;
let customerTrackingMaps = new Map();
let liveRiderMapRefreshTimer = null;
const riderLocationStorageKey = 'kiryaRiderLiveLocations';
const riderLocationMaxAgeMs = 120000;
let customerTrackingOrders = [];

const riderPartnerFallback = [];
const riderActiveStatuses = ['accepted', 'assigned', 'picked-up', 'in-transit'];

function readRiderCollection(key, fallback = []) {
    try {
        const raw = localStorage.getItem(key);
        if (raw === null) return fallback.map(record => ({ ...record }));
        const records = JSON.parse(raw);
        if (!Array.isArray(records)) throw new Error(`Saved ${key} data is not a list.`);
        if (key === 'kiryaMerchantPartners') {
            return records.map(partner => ({
                ...partner,
                verificationStatus: ['verified', 'pending', 'rejected'].includes(partner.verificationStatus) ? partner.verificationStatus : 'verified',
                adminAudit: Array.isArray(partner.adminAudit) ? partner.adminAudit : []
            }));
        }
        return records;
    } catch (error) {
        console.error(`Unable to read rider workflow data for ${key}.`, error);
        showToast('Rider data could not be loaded. Refresh and try again.');
        return null;
    }
}

function readLiveRiderLocations() {
    try {
        const raw = localStorage.getItem(riderLocationStorageKey);
        if (raw === null) return [];
        const locations = JSON.parse(raw);
        if (!Array.isArray(locations) || locations.some(location =>
            !location || !Number.isInteger(Number(location.partnerId)) ||
            !Number.isFinite(location.latitude) || Math.abs(location.latitude) > 90 ||
            !Number.isFinite(location.longitude) || Math.abs(location.longitude) > 180 ||
            !Number.isFinite(Date.parse(location.updatedAt))
        )) throw new Error('Saved rider locations are invalid.');
        return locations;
    } catch (error) {
        console.error('Unable to read live rider locations.', error);
        showToast('Live rider locations could not be loaded.');
        return null;
    }
}

function writeLiveRiderLocations(locations) {
    try {
        localStorage.setItem(riderLocationStorageKey, JSON.stringify(locations));
        return true;
    } catch (error) {
        console.error('Unable to share the live rider location.', error);
        showToast('Your live location could not be shared on this device.');
        return false;
    }
}

function liveRiderMarkerIcon() {
    return L.divIcon({
        className: 'live-rider-marker',
        html: '<img src="assets/Delivery%20Guy%20on%20Bicycle%2C%20Cycle%2C%20and%20Bike.svg" alt="">',
        iconSize: [48, 48],
        iconAnchor: [24, 24]
    });
}

function createTrackingMap(element) {
    const streetLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
        attribution: '&copy; OpenStreetMap contributors &copy; Esri',
        maxZoom: 19
    });
    return L.map(element, { zoomControl: true, layers: [streetLayer] }).setView([0.3476, 32.5825], 12);
}

function merchantStoreMarkerIcon() {
    return L.divIcon({
        className: 'merchant-store-marker',
        html: '<span aria-hidden="true">🏪</span>',
        iconSize: [42, 42],
        iconAnchor: [21, 21]
    });
}

function updateStoreMarker(mapInstance, marker) {
    if (!mapInstance) return marker;
    if (!merchantPickupCoordinates) {
        marker?.remove();
        return null;
    }
    const position = [merchantPickupCoordinates.latitude, merchantPickupCoordinates.longitude];
    const popup = `${escapeMerchantText(merchantPickupAddress || 'Merchant pickup location')}`;
    if (marker) {
        marker.setLatLng(position);
        marker.setPopupContent(popup);
        if (mapInstance === merchantRiderTrackingMap && merchantRiderTrackingMarkers.size === 0) {
            mapInstance.setView(position, 14);
        }
        return marker;
    }
    const storeMarker = L.marker(position, {
        icon: merchantStoreMarkerIcon(),
        draggable: mapInstance === merchantPickupMap
    }).addTo(mapInstance).bindPopup(popup);
    if (mapInstance === merchantRiderTrackingMap && merchantRiderTrackingMarkers.size === 0) {
        mapInstance.setView(position, 14);
    }
    if (mapInstance === merchantPickupMap) {
        storeMarker.on('dragend', event => selectMerchantPickupLocation(event.target.getLatLng()));
    }
    return storeMarker;
}

function updateMerchantPickupMarkers() {
    merchantPickupMarker = updateStoreMarker(merchantPickupMap, merchantPickupMarker);
    merchantTrackingStoreMarker = updateStoreMarker(merchantRiderTrackingMap, merchantTrackingStoreMarker);
}

async function selectMerchantPickupLocation(latlng) {
    merchantPickupCoordinates = { latitude: latlng.lat, longitude: latlng.lng };
    updateMerchantPickupMarkers();
    const input = document.getElementById('merchantPickupAddress');
    const status = document.getElementById('merchantPickupAddressStatus');
    if (status) status.textContent = 'Map location selected. Looking up the street address…';
    const selectedCoordinates = merchantPickupCoordinates;
    try {
        const response = await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${latlng.lat}&lon=${latlng.lng}&format=json&accept-language=en&language=en`);
        if (!response.ok) throw new Error(`Address lookup failed with status ${response.status}.`);
        const result = await response.json();
        if (merchantPickupCoordinates !== selectedCoordinates) return;
        const address = result.address
            ? [result.address.road, result.address.house_number, result.address.suburb || result.address.village, result.address.city || result.address.town || result.address.state, result.address.country].filter(Boolean).join(', ')
            : result.display_name;
        if (address) input.value = address.slice(0, 180);
        if (status) status.textContent = address
            ? 'Address found. Save pickup location to confirm this map pin.'
            : `Map pin selected at ${latlng.lat.toFixed(5)}, ${latlng.lng.toFixed(5)}. Enter an address and save.`;
    } catch (error) {
        console.error('Unable to look up the selected merchant pickup address.', error);
        if (status) status.textContent = `Map pin selected at ${latlng.lat.toFixed(5)}, ${latlng.lng.toFixed(5)}. Enter an address and save.`;
    }
}

function initMerchantPickupMap() {
    const element = document.getElementById('merchantPickupMap');
    if (!element || merchantPickupMap) return;
    merchantPickupMap = createTrackingMap(element);
    if (merchantPickupCoordinates) {
        merchantPickupMap.setView([merchantPickupCoordinates.latitude, merchantPickupCoordinates.longitude], 15);
    }
    merchantPickupMap.on('click', event => selectMerchantPickupLocation(event.latlng));
    updateMerchantPickupMarkers();
    merchantPickupMarker?.on('dragend', event => selectMerchantPickupLocation(event.target.getLatLng()));
}

function ensureLiveRiderMapRefresh() {
    if (liveRiderMapRefreshTimer === null) {
        liveRiderMapRefreshTimer = setInterval(refreshLiveRiderMaps, 30000);
    }
}

function getFreshRiderLocation(locations, partnerId) {
    const location = locations.find(record => String(record.partnerId) === String(partnerId));
    return location && Date.now() - Date.parse(location.updatedAt) <= riderLocationMaxAgeMs
        ? location
        : null;
}

function updateRiderPickupDestination() {
    if (!riderMap) return;
    const delivery = getRiderActiveDelivery(readRiderDeliveries() || [], riderCurrentPartner());
    const coordinates = delivery?.marketplace ? delivery.pickupCoordinates : merchantPickupCoordinates;
    const address = delivery?.marketplace ? delivery.pickupAddress : merchantPickupAddress;
    if (!coordinates) {
        riderPickupMarker?.remove();
        riderPickupMarker = null;
        return;
    }
    const position = [coordinates.latitude, coordinates.longitude];
    const popup = `${escapeMerchantText(delivery?.marketplace ? delivery.merchantName : merchantProfile.name)} · ${escapeMerchantText(address || 'Pickup location')}`;
    if (riderPickupMarker) {
        riderPickupMarker.setLatLng(position);
        riderPickupMarker.setPopupContent(popup);
        return;
    }
    riderPickupMarker = L.marker(position, { icon: merchantStoreMarkerIcon() })
        .addTo(riderMap)
        .bindPopup(popup);
}

function distanceBetweenCoordinates(first, second) {
    const toRadians = value => value * Math.PI / 180;
    const latitudeDelta = toRadians(second.lat - first.lat);
    const longitudeDelta = toRadians(second.lng - first.lng);
    const value = Math.sin(latitudeDelta / 2) ** 2 +
        Math.cos(toRadians(first.lat)) * Math.cos(toRadians(second.lat)) *
        Math.sin(longitudeDelta / 2) ** 2;
    return 6371000 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

function getRiderMarketplacePosition() {
    const liveMarkerLocation = riderLocationMarker?.getLatLng();
    if (liveMarkerLocation) return { position: liveMarkerLocation, source: 'live GPS' };
    const partner = riderCurrentPartner();
    const storedLocation = partner && getFreshRiderLocation(readLiveRiderLocations() || [], partner.id);
    if (storedLocation) return { position: { lat: storedLocation.latitude, lng: storedLocation.longitude }, source: 'live GPS' };
    return null;
}

function getOfferDistanceFromRider(offer) {
    const riderPosition = getRiderMarketplacePosition();
    if (!riderPosition) return { distanceKm: null, source: 'GPS unavailable' };
    const { position, source } = riderPosition;
    const pickup = { lat: offer.pickupCoordinates.latitude, lng: offer.pickupCoordinates.longitude };
    return {
        distanceKm: distanceBetweenCoordinates(position, pickup) / 1000,
        source
    };
}

function getMerchantCategoryKey(category) {
    const value = String(category || '').trim().toLowerCase();
    if (['restaurant', 'food', 'bakery'].includes(value)) return 'restaurant';
    if (['grocery', 'groceries'].includes(value)) return 'grocery';
    if (value === 'pharmacy') return 'pharmacy';
    if (value === 'bar') return 'bar';
    if (value === 'retail') return 'retail';
    return value || 'delivery';
}

function getMerchantCategoryIcon(category) {
    return {
        restaurant: '\ud83c\udf7d\ufe0f',
        pharmacy: '\ud83d\udc8a',
        bar: '\ud83c\udf78',
        grocery: '\ud83d\uded2',
        retail: '\ud83d\udecd\ufe0f'
    }[getMerchantCategoryKey(category)] || '\ud83d\udce6';
}

function marketplaceOfferIcon(offer) {
    const commission = Math.round(offer.commissionAmount / 1000);
    return L.divIcon({
        className: 'marketplace-delivery-marker',
        html: `<span aria-hidden="true">${getMerchantCategoryIcon(offer.category)}</span><b>UGX ${commission}k</b>`,
        iconSize: [86, 58],
        iconAnchor: [43, 48]
    });
}

function marketplaceOfferPopup(offer) {
    const riderDistance = getOfferDistanceFromRider(offer);
    const isRequestable = isRiderOnline && riderCurrentPartner()?.status === 'active';
    return `<article class="marketplace-offer-popup">
      <span class="marketplace-offer-category">${escapeMerchantText(offer.category || 'Delivery')}</span>
    <h3>${escapeMerchantText(offer.orderNumber || `MAP-${offer.id}`)} · ${escapeMerchantText(offer.title)}</h3>
    <p>${escapeMerchantText(offer.customerName || 'Customer')} · ${escapeMerchantText(offer.dropoffArea)}</p>
      <p>${escapeMerchantText(offer.description)}</p>
      <strong class="marketplace-commission">Rider commission · ${formatMerchantCurrency(offer.commissionAmount)}</strong>
      <dl><div><dt>Pickup</dt><dd>${escapeMerchantText(offer.pickupAddress)}</dd></div>
        <div><dt>Drop-off area</dt><dd>${escapeMerchantText(offer.dropoffArea)}</dd></div>
        <div><dt>Pickup to drop-off</dt><dd>~${Number(offer.pickupToDropoffKm).toFixed(1)} km route estimate</dd></div>
        <div><dt>Pickup from you</dt><dd>${riderDistance.distanceKm === null ? escapeMerchantText(riderDistance.source) : `${riderDistance.distanceKm.toFixed(1)} km · ${escapeMerchantText(riderDistance.source)} straight-line estimate`}</dd></div></dl>
      <button type="button" data-marketplace-request="${offer.id}" ${isRequestable ? '' : 'disabled'}>${isRequestable ? 'Request this pickup' : 'Go online to request'}</button>
      <small>Admin approval is required before the vendor receives a confirmed rider assignment.</small>
    </article>`;
}

function adminMapIcon(className, markup, iconSize = [40, 42], iconAnchor = [20, 36]) {
    return L.divIcon({ className: `admin-map-transparent-icon ${className}`, html: markup, iconSize, iconAnchor });
}

function adminRiderMapIcon(vehicle, isStale = false) {
    const value = String(vehicle || '').toLowerCase();
    const symbol = /car|van|auto/.test(value) ? '🚗' : /walk|foot/.test(value) ? '🚶' : /bicycle|cycle/.test(value) ? '🚲' : '🏍️';
    return adminMapIcon(`admin-map-rider-icon${isStale ? ' stale' : ''}`, `<span aria-hidden="true">${symbol}</span>`);
}

function upsertAdminMarketplaceMarker(key, position, icon, popupContent) {
    let marker = adminMarketplaceMarkers.get(key);
    if (!marker) {
        marker = L.marker(position, { icon, keyboard: true }).addTo(adminMarketplaceCluster || adminMarketplaceMap);
        marker.bindPopup(popupContent, { maxWidth: 300 });
        marker.bindTooltip(popupContent, { direction: 'top', sticky: true, opacity: 0.98, className: 'admin-map-hover-tooltip' });
        adminMarketplaceMarkers.set(key, marker);
    } else {
        marker.setLatLng(position);
        marker.setIcon(icon);
        marker.setPopupContent(popupContent);
        marker.setTooltipContent(popupContent);
        adminMarketplaceCluster?.refreshClusters(marker);
    }
    return marker;
}

function readAdminMarketplaceMapFilters() {
    return {
        status: document.getElementById('adminMapStatusFilter')?.value || 'all',
        category: document.getElementById('adminMapCategoryFilter')?.value || 'all',
        vehicle: document.getElementById('adminMapVehicleFilter')?.value || 'all',
        area: (document.getElementById('adminMapAreaFilter')?.value || '').trim().toLowerCase(),
        showRiders: document.getElementById('adminMapShowRiders')?.checked !== false,
        showVendors: document.getElementById('adminMapShowVendors')?.checked !== false,
        showItems: document.getElementById('adminMapShowItems')?.checked !== false,
        showDropoffs: document.getElementById('adminMapShowDropoffs')?.checked !== false
    };
}

function fitAdminMarketplaceMapToVisibleMarkers() {
    if (!adminMarketplaceMap) return;
    const points = [...adminMarketplaceMarkers.values()]
        .filter(marker => typeof marker.getLatLng === 'function')
        .map(marker => marker.getLatLng());
    if (!points.length) {
        showToast('No visible map markers match these filters.');
        return;
    }
    adminMarketplaceMap.fitBounds(L.latLngBounds(points), { padding: [36, 36], maxZoom: 15, animate: true });
}

function formatLocationAge(updatedAt) {
    const ageSeconds = Math.max(0, Math.floor((Date.now() - Date.parse(updatedAt)) / 1000));
    if (ageSeconds < 60) return `${ageSeconds}s ago`;
    if (ageSeconds < 3600) return `${Math.floor(ageSeconds / 60)}m ago`;
    return `${Math.floor(ageSeconds / 3600)}h ago`;
}

function requestAdminMarketplaceRoute(offer, routeCoordinates) {
    const key = String(offer.id);
    if (adminMarketplaceRouteCache.has(key) || adminMarketplaceRouteRequests.has(key) ||
        adminMarketplaceRouteCache.size + adminMarketplaceRouteRequests.size >= 3) return;
    adminMarketplaceRouteRequests.add(key);
    const [pickup, dropoff] = routeCoordinates;
    const routeUrl = `https://router.project-osrm.org/route/v1/driving/${pickup[1]},${pickup[0]};${dropoff[1]},${dropoff[0]}?overview=full&geometries=geojson&steps=false`;
    fetch(routeUrl).then(response => {
        if (!response.ok) throw new Error(`Route request failed with status ${response.status}.`);
        return response.json();
    }).then(result => {
        const route = result.code === 'Ok' ? result.routes?.[0] : null;
        if (!route?.geometry?.coordinates?.length) throw new Error('No road route was returned.');
        adminMarketplaceRouteCache.set(key, {
            coordinates: route.geometry.coordinates.map(([longitude, latitude]) => [latitude, longitude]),
            distanceKm: route.distance / 1000,
            durationMinutes: Math.max(1, Math.round(route.duration / 60))
        });
        renderAdminMarketplaceMap();
    }).catch(error => {
        console.warn(`Admin map route estimate unavailable for job ${key}.`, error);
        adminMarketplaceRouteCache.set(key, { unavailable: true });
        renderAdminMarketplaceMap();
    }).finally(() => adminMarketplaceRouteRequests.delete(key));
}

function bindAdminMarketplaceMapControls() {
    if (adminMarketplaceMapControlsInitialized) return;
    adminMarketplaceMapControlsInitialized = true;
    ['adminMapStatusFilter', 'adminMapCategoryFilter', 'adminMapVehicleFilter'].forEach(id => {
        document.getElementById(id)?.addEventListener('change', renderAdminMarketplaceMap);
    });
    document.getElementById('adminMapAreaFilter')?.addEventListener('input', renderAdminMarketplaceMap);
    ['adminMapShowRiders', 'adminMapShowVendors', 'adminMapShowItems', 'adminMapShowDropoffs'].forEach(id => {
        document.getElementById(id)?.addEventListener('change', renderAdminMarketplaceMap);
    });
    document.getElementById('adminMapFitVisible')?.addEventListener('click', fitAdminMarketplaceMapToVisibleMarkers);
}

function initAdminMarketplaceMap() {
    const element = document.getElementById('adminMarketplaceMap');
    if (!element || adminMarketplaceMap) return;
    adminMarketplaceMap = createTrackingMap(element);
    if (L.markerClusterGroup) {
        adminMarketplaceCluster = L.markerClusterGroup({ chunkedLoading: true, maxClusterRadius: 42, showCoverageOnHover: false });
        adminMarketplaceMap.addLayer(adminMarketplaceCluster);
    }
    adminMarketplaceMap.setView([1.15, 32.35], 6);
    ensureLiveRiderMapRefresh();
    bindAdminMarketplaceMapControls();
    renderAdminMarketplaceMap();
}

function renderAdminMarketplaceMap() {
    if (!adminMarketplaceMap) return;
    const filters = readAdminMarketplaceMapFilters();
    const visibleKeys = new Set();
    const riderLocations = readLiveRiderLocations() || [];
    const status = document.getElementById('adminMapDataStatus');
    const vehicleMatches = (vehicle, selected) => selected === 'all' ||
        (selected === 'car' ? /car|van|auto/i.test(vehicle) :
            selected === 'walking' ? /walk|foot/i.test(vehicle) : /bike|motorcycle|bicycle|cycle/i.test(vehicle));
    const riderSearchMatches = rider => !filters.area || `${rider.name} ${rider.area}`.toLowerCase().includes(filters.area);
    const partners = (merchantPartners || []).filter(partner => partner.status === 'active');
    const riderRows = filters.showRiders ? partners.flatMap(partner => {
        const savedLocation = riderLocations.find(record => String(record.partnerId) === String(partner.id));
        const freshLocation = partner.availability === 'available' ? getFreshRiderLocation(riderLocations, partner.id) : null;
        const staleLocation = savedLocation && Date.now() - Date.parse(savedLocation.updatedAt) > riderLocationMaxAgeMs
            ? savedLocation
            : null;
        const location = freshLocation || staleLocation;
        if (!location) return [];
        return {
            id: `partner-${partner.id}`,
            name: partner.name,
            vehicle: partner.vehicle,
            availability: riderIsVerified(partner) ? partner.availability || 'available' : 'off-duty',
            verificationStatus: partner.verificationStatus || 'pending',
            latitude: location.latitude,
            longitude: location.longitude,
            area: partner.area || '',
            live: Boolean(freshLocation),
            stale: Boolean(staleLocation),
            updatedAt: location?.updatedAt
        };
    }).filter(rider => vehicleMatches(rider.vehicle, filters.vehicle) && riderSearchMatches(rider)) : [];
    riderRows.forEach(rider => {
        const key = `rider:${rider.id}`;
        visibleKeys.add(key);
        const locationLabel = rider.live
            ? `Live GPS · ${formatLocationAge(rider.updatedAt)}`
            : `STALE GPS · last update ${formatLocationAge(rider.updatedAt)}`;
        upsertAdminMarketplaceMarker(key, [rider.latitude, rider.longitude], adminRiderMapIcon(rider.vehicle, rider.stale),
            `<strong>${escapeMerchantText(rider.name)}</strong><br>${escapeMerchantText(rider.vehicle)} rider · ${escapeMerchantText(rider.availability)}<br>Verification: ${escapeMerchantText(rider.verificationStatus)}<br>${escapeMerchantText(rider.area || '')}<br>${escapeMerchantText(locationLabel)}`);
    });

    const visibleOffers = marketplaceOffers.filter(offer =>
        ['available', 'requested', 'approved'].includes(offer.status) &&
        (filters.status === 'all' || filters.status === offer.status) &&
        (filters.category === 'all' || getMerchantCategoryKey(filters.category) === getMerchantCategoryKey(offer.category)) &&
        (!filters.area || `${offer.vendorName} ${offer.pickupAddress} ${offer.dropoffArea}`.toLowerCase().includes(filters.area))
    );
    visibleOffers.forEach(offer => {
        const id = String(offer.id);
        const pickup = [offer.pickupCoordinates.latitude, offer.pickupCoordinates.longitude];
        const vendor = [offer.vendorCoordinates.latitude, offer.vendorCoordinates.longitude];
        const dropoff = [offer.dropoffCoordinates.latitude, offer.dropoffCoordinates.longitude];
        const vendorKey = `vendor:${id}`;
        const itemKey = `item:${id}`;
        const dropoffKey = `dropoff:${id}`;
        if (filters.showVendors) {
            visibleKeys.add(vendorKey);
            upsertAdminMarketplaceMarker(vendorKey, vendor,
                adminMapIcon('admin-map-vendor-icon', '<span aria-hidden="true">🏪</span>'),
                `<strong>${escapeMerchantText(offer.vendorName)}</strong><br>${escapeMerchantText(offer.pickupAddress)}<br>Vendor pickup point`);
        }
        if (filters.showItems) {
            visibleKeys.add(itemKey);
            const routeEstimate = adminMarketplaceRouteCache.get(id);
            const estimateText = routeEstimate && !routeEstimate.unavailable
                ? `Road route: ${routeEstimate.distanceKm.toFixed(1)} km · about ${routeEstimate.durationMinutes} min`
                : `Sample estimate: ~${Number(offer.pickupToDropoffKm).toFixed(1)} km`;
            upsertAdminMarketplaceMarker(itemKey, pickup,
                adminMapIcon('admin-map-item-icon', `<span aria-hidden="true">${getMerchantCategoryIcon(offer.category)}</span><b>${formatMerchantCurrency(offer.commissionAmount)}</b>`, [118, 54], [59, 46]),
                `<strong>${escapeMerchantText(offer.orderNumber || `MAP-${offer.id}`)} · ${escapeMerchantText(offer.title)}</strong><br>${escapeMerchantText(offer.description)}<br>${escapeMerchantText(offer.customerName || 'Sample customer')}<br>${escapeMerchantText(offer.vendorName)}<br>Commission: ${formatMerchantCurrency(offer.commissionAmount)}<br>${escapeMerchantText(estimateText)}<br>Status: ${escapeMerchantText(offer.status)}`);
            const routeKey = `route:${id}`;
            visibleKeys.add(routeKey);
            const existingRoute = adminMarketplaceMarkers.get(routeKey);
            const lineCoordinates = routeEstimate?.coordinates || [pickup, dropoff];
            if (existingRoute) {
                existingRoute.setLatLngs(lineCoordinates);
                existingRoute.setStyle({ dashArray: routeEstimate?.coordinates ? null : '5 7' });
            }
            else adminMarketplaceMarkers.set(routeKey, L.polyline(lineCoordinates, { color: '#147b68', weight: 3, opacity: 0.72, dashArray: routeEstimate?.coordinates ? null : '5 7', interactive: false }).addTo(adminMarketplaceMap));
            requestAdminMarketplaceRoute(offer, [pickup, dropoff]);
        }
        if (filters.showDropoffs) {
            visibleKeys.add(dropoffKey);
            upsertAdminMarketplaceMarker(dropoffKey, dropoff,
                adminMapIcon('admin-map-dropoff-icon', '<span aria-hidden="true">📍</span>'),
                `<strong>Customer drop-off</strong><br>${escapeMerchantText(offer.dropoffArea)}<br>Approximate destination; exact address hidden`);
        }
    });

    const dataStatus = `${riderRows.filter(rider => rider.live).length} live GPS · ${riderRows.filter(rider => rider.stale).length} stale GPS · ${riderRows.filter(rider => !rider.live && !rider.stale).length} sample rider positions · ${visibleOffers.length} matching jobs`;
    const routedCount = visibleOffers.filter(offer => {
        const estimate = adminMarketplaceRouteCache.get(String(offer.id));
        return estimate && !estimate.unavailable;
    }).length;
    if (status) status.textContent = `${dataStatus}. ${routedCount} road routes calculated; remaining routes use labeled sample estimates.`;

    for (const [key, marker] of adminMarketplaceMarkers) {
        if (!visibleKeys.has(key)) {
            marker.remove();
            adminMarketplaceMarkers.delete(key);
        }
    }
}

function renderMarketplaceMapOffers() {
    const count = document.getElementById('riderMarketplaceCount');
    const partner = riderCurrentPartner();
    const riderPosition = getRiderMarketplacePosition().position;
    const offers = marketplaceOffers.filter(offer => {
        if (offer.status !== 'available') return false;
        const pickup = { lat: offer.pickupCoordinates.latitude, lng: offer.pickupCoordinates.longitude };
        return distanceBetweenCoordinates(riderPosition, pickup) / 1000 <= 35;
    });
    if (count) count.textContent = `${offers.length} nearby · ${partner?.area || 'Uganda'}`;
    if (!riderMap) return;
    const offerIds = new Set(offers.map(offer => String(offer.id)));
    for (const [id, marker] of marketplaceDeliveryMarkers) {
        if (!offerIds.has(id)) {
            marker.remove();
            marketplaceDeliveryMarkers.delete(id);
            marketplaceDestinationMarkers.get(id)?.remove();
            marketplaceDestinationMarkers.delete(id);
            marketplaceRouteLines.get(id)?.remove();
            marketplaceRouteLines.delete(id);
        }
    }
    offers.forEach(offer => {
        const id = String(offer.id);
        let marker = marketplaceDeliveryMarkers.get(id);
        const position = [offer.pickupCoordinates.latitude, offer.pickupCoordinates.longitude];
        const tooltip = `<strong>${escapeMerchantText(offer.title)}</strong><br>${escapeMerchantText(offer.description)}<br><b>${formatMerchantCurrency(offer.commissionAmount)}</b>`;
        if (!marker) {
            marker = L.marker(position, { icon: marketplaceOfferIcon(offer), keyboard: true }).addTo(riderMap);
            marker.bindTooltip(tooltip, { direction: 'top', sticky: true, opacity: 0.98 });
            marker.bindPopup(marketplaceOfferPopup(offer), { maxWidth: 320, minWidth: 260 });
            marker.on('popupopen', event => {
                const button = event.popup.getElement()?.querySelector('[data-marketplace-request]');
                button?.addEventListener('click', () => requestMarketplaceDelivery(button.dataset.marketplaceRequest), { once: true });
            });
            marketplaceDeliveryMarkers.set(id, marker);
        } else {
            marker.setLatLng(position);
            marker.setIcon(marketplaceOfferIcon(offer));
            marker.setTooltipContent(tooltip);
            marker.setPopupContent(marketplaceOfferPopup(offer));
        }
        const destination = [offer.dropoffCoordinates.latitude, offer.dropoffCoordinates.longitude];
        let destinationMarker = marketplaceDestinationMarkers.get(id);
        if (!destinationMarker) {
            destinationMarker = L.marker(destination, {
                icon: L.divIcon({
                    className: 'marketplace-dropoff-marker',
                    html: '<span>DROP</span>',
                    iconSize: [54, 22],
                    iconAnchor: [27, 11]
                })
            }).addTo(riderMap).bindTooltip(`Approximate drop-off · ${escapeMerchantText(offer.dropoffArea)}`, { direction: 'top' });
            marketplaceDestinationMarkers.set(id, destinationMarker);
        } else {
            destinationMarker.setLatLng(destination);
            destinationMarker.setTooltipContent(`Approximate drop-off · ${escapeMerchantText(offer.dropoffArea)}`);
        }
        const routeCoordinates = [position, destination];
        let routeLine = marketplaceRouteLines.get(id);
        if (!routeLine) {
            routeLine = L.polyline(routeCoordinates, { color: '#087a67', weight: 2, opacity: 0.58, dashArray: '5 7', interactive: false }).addTo(riderMap);
            marketplaceRouteLines.set(id, routeLine);
        } else {
            routeLine.setLatLngs(routeCoordinates);
        }
    });
}

function requestMarketplaceDelivery(offerId) {
    const partner = riderCurrentPartner();
    if (!partner || partner.status !== 'active' || !riderIsVerified(partner) || !isRiderOnline || partner.availability !== 'available') {
        showToast(`Go online with an active${isRiderVerificationRequired() ? ', verified' : ''} rider account before requesting a pickup.`);
        return;
    }
    const deliveries = readRiderDeliveries();
    if (!deliveries) return;
    if (getRiderActiveDelivery(deliveries, partner)) {
        showToast('Complete your current delivery before requesting another pickup.');
        return;
    }
    const offer = marketplaceOffers.find(record => String(record.id) === String(offerId));
    if (!offer || offer.status !== 'available') {
        showToast('This pickup is no longer available.');
        renderMarketplaceMapOffers();
        return;
    }
    const requestedAt = new Date().toISOString();
    const nextOffers = marketplaceOffers.map(record => String(record.id) === String(offer.id)
        ? {
            ...record,
            status: 'requested',
            requestedPartnerId: partner.id,
            requestedPartnerName: partner.name,
            requestedPartnerPhone: partner.phone,
            requestedAt,
            statusHistory: [...(record.statusHistory || []), { status: 'requested', at: requestedAt, actor: partner.name }]
        }
        : record
    );
    if (!saveMarketplaceOffers(nextOffers)) return;
    renderMarketplaceMapOffers();
    renderAdminMarketplaceMap();
    renderAdminMarketplaceRequests();
    renderAdminMarketplaceAudit();
    renderAdminDemoMetrics();
    renderAdminNav();
    showToast(`Request sent for ${offer.title}. Waiting for admin approval.`);
}

function renderAdminMarketplaceRequests() {
    const list = document.getElementById('adminMarketplaceRequests');
    const count = document.getElementById('adminMarketplaceRequestCount');
    if (!list || !count) return;
    const requests = marketplaceOffers.filter(offer => offer.status === 'requested');
    count.textContent = `${requests.length} pending`;
    list.innerHTML = requests.length ? requests.map(offer => `
      <article class="admin-marketplace-request">
        <div><span class="marketplace-offer-category">${escapeMerchantText(offer.category || 'Delivery')}</span><h4>${escapeMerchantText(offer.title)}</h4>
          <p>${escapeMerchantText(offer.description)}</p><p><strong>${escapeMerchantText(offer.requestedPartnerName || 'Rider')}</strong> · ${escapeMerchantText(offer.requestedPartnerPhone || '')}</p>
          <p>${escapeMerchantText(offer.vendorName)} · ${escapeMerchantText(offer.pickupAddress)} → ${escapeMerchantText(offer.dropoffArea)}</p>
          <strong>${formatMerchantCurrency(offer.commissionAmount)} · ~${Number(offer.pickupToDropoffKm).toFixed(1)} km</strong></div>
        <div class="admin-marketplace-actions"><button type="button" data-marketplace-review="approve" data-marketplace-id="${offer.id}">Approve &amp; notify vendor</button><button type="button" class="reject" data-marketplace-review="reject" data-marketplace-id="${offer.id}">Reject</button></div>
      </article>`).join('') : '<div class="admin-marketplace-empty">No rider pickup requests are waiting for approval.</div>';
}

function renderAdminMarketplaceAudit() {
    const list = document.getElementById('adminMarketplaceAudit');
    if (!list) return;
    const offerEvents = marketplaceOffers.flatMap(offer => (offer.statusHistory || []).map(event => ({
        ...event,
        itemTitle: offer.title,
        source: 'Marketplace request'
    })));
    const deliveryEvents = merchantDeliveries.filter(delivery => delivery.marketplace).flatMap(delivery => [
        ...(delivery.statusHistory || []).map(event => ({
            ...event,
            itemTitle: delivery.itemTitle || delivery.order,
            source: 'Delivery assignment'
        })),
        ...(delivery.payoutHistory || []).map(event => ({
            ...event,
            itemTitle: delivery.itemTitle || delivery.order,
            source: 'Commission payout'
        }))
    ]);
    const events = [...offerEvents, ...deliveryEvents]
        .filter(event => Number.isFinite(Date.parse(event.at)))
        .sort((first, second) => Date.parse(second.at) - Date.parse(first.at))
        .slice(0, 30);
    list.innerHTML = events.length ? events.map(event => `
      <article class="admin-marketplace-audit-entry">
        <div><strong>${escapeMerchantText(event.itemTitle)}</strong><span>${escapeMerchantText(event.status)} · ${escapeMerchantText(event.source)}</span></div>
        <small>${escapeMerchantText(event.actor || 'System')} · ${escapeMerchantText(new Date(event.at).toLocaleString())}</small>
        ${event.reason ? `<p>Reason: ${escapeMerchantText(event.reason)}</p>` : ''}
        ${event.riderAttestation ? `<p>${escapeMerchantText(event.riderAttestation)}; rider attestation, not independent proof.</p>` : ''}
      </article>`).join('') : '<div class="admin-marketplace-empty">Marketplace request and delivery events will appear here.</div>';
}

function resetAdminRiderForm() {
    const form = document.getElementById('adminRiderForm');
    if (!form) return;
    form.reset();
    editingAdminRiderId = null;
    document.getElementById('adminRiderFormTitle').textContent = 'Register a rider';
    document.getElementById('adminRiderSubmit').textContent = 'Register rider';
    document.getElementById('adminRiderCancel').hidden = true;
    closeLegacyFormDialog(form);
}

function renderAdminRiderReview() {
    const tableBody = document.getElementById('adminRiderTableBody');
    const count = document.getElementById('adminRiderCount');
    if (!tableBody || !count) return;
    const search = (document.getElementById('adminRiderSearch')?.value || '').trim().toLocaleLowerCase();
    const statusFilter = document.getElementById('adminRiderFilter')?.value || 'all';
    const riders = merchantPartners.filter(partner =>
        (statusFilter === 'all' || partner.status === statusFilter) &&
        `${partner.name} ${partner.phone} ${partner.email} ${partner.vehicle} ${partner.area} ${partner.verificationStatus} ${partner.status}`
            .toLocaleLowerCase().includes(search)
    );
    count.textContent = `${riders.length} ${riders.length === 1 ? 'rider' : 'riders'}`;
    adminRiderRecordCount = merchantPartners.length;
    const navCount = document.querySelector('.admin-nav-item[data-section="riders"] .admin-nav-badge');
    if (navCount) navCount.textContent = String(merchantPartners.length);
    tableBody.innerHTML = riders.length ? riders.map(partner => {
        const activeAssignments = merchantDeliveries.filter(delivery =>
            riderOwnsDelivery(delivery, partner) && riderActiveStatuses.includes(delivery.status)
        ).length;
        const latestAudit = partner.adminAudit?.at(-1);
        const actions = partner.verificationStatus === 'pending'
            ? `<button class="mini-btn" type="button" data-admin-rider-action="verify" data-partner-id="${partner.id}">Verify</button><button class="mini-btn danger" type="button" data-admin-rider-action="reject" data-partner-id="${partner.id}">Reject</button>`
            : partner.verificationStatus === 'rejected'
                ? `<button class="mini-btn" type="button" data-admin-rider-action="reopen" data-partner-id="${partner.id}">Reopen review</button>`
                : partner.status === 'active'
                    ? `<button class="mini-btn danger" type="button" data-admin-rider-action="suspend" data-partner-id="${partner.id}" ${activeAssignments ? 'disabled' : ''}>Suspend</button>`
                    : `<button class="mini-btn" type="button" data-admin-rider-action="activate" data-partner-id="${partner.id}">Reactivate</button>`;
        return `<tr>
            <td><strong>${escapeHtml(partner.name)}</strong>${partner.demoSample || partner.sample ? '<small class="admin-table-area">Sample rider</small>' : ''}${latestAudit ? `<small class="admin-table-area">Last action: ${escapeHtml(latestAudit.action)}</small>` : ''}</td>
            <td>${escapeHtml(partner.phone)}${partner.email ? `<small class="admin-table-area">${escapeHtml(partner.email)}</small>` : ''}</td>
            <td>${escapeHtml(partner.vehicle)}</td>
            <td>${escapeHtml(partner.area)}</td>
            <td><span class="status-badge ${partner.verificationStatus === 'verified' ? 'success' : partner.verificationStatus === 'pending' ? 'pending' : 'danger'}">${escapeHtml(partner.verificationStatus)}</span><small class="admin-table-area">${escapeHtml(partner.status)} account · ${activeAssignments} active deliveries</small></td>
            <td class="admin-vendor-actions">
                <button class="mini-btn" type="button" data-rider-edit="${partner.id}">Edit</button>
                ${actions}
                <button class="mini-btn danger" type="button" data-rider-delete="${partner.id}" ${activeAssignments ? 'disabled title="Resolve active deliveries before removing this rider"' : ''}>Delete</button>
            </td>
        </tr>`;
    }).join('') : '<tr><td colspan="6" class="empty-state">No riders match this search. Register a rider using the form above.</td></tr>';
}

function bindAdminRiderManagement() {
    const form = document.getElementById('adminRiderForm');
    const tableBody = document.getElementById('adminRiderTableBody');
    if (!form || !tableBody || form.dataset.bound === 'true') return;
    form.dataset.bound = 'true';
    form.addEventListener('submit', event => {
        event.preventDefault();
        if (!form.reportValidity()) return;
        const values = Object.fromEntries(new FormData(form).entries());
        const name = String(values.name).trim();
        const phone = String(values.phone).trim();
        const email = String(values.email).trim();
        const duplicateContact = merchantPartners.some(partner =>
            String(partner.id) !== String(editingAdminRiderId) &&
            (partner.phone.replace(/\s+/g, '') === phone.replace(/\s+/g, '') ||
                (email && partner.email.toLocaleLowerCase() === email.toLocaleLowerCase()))
        );
        if (duplicateContact) {
            showToast('A rider with this phone number or email address is already registered.');
            return;
        }
        const existing = merchantPartners.find(partner => String(partner.id) === String(editingAdminRiderId));
        const updatedRider = {
            ...(existing || {}),
            id: existing?.id ?? Math.max(0, ...merchantPartners.map(partner => Number(partner.id) || 0)) + 1,
            name,
            phone,
            email,
            vehicle: String(values.vehicle),
            area: String(values.area).trim(),
            status: existing?.status || 'inactive',
            availability: existing?.availability || 'off-duty',
            verificationStatus: existing?.verificationStatus || 'pending',
            adminAudit: existing?.adminAudit || [],
            ...(existing ? {} : { sample: false })
        };
        const nextPartners = existing
            ? merchantPartners.map(partner => String(partner.id) === String(existing.id) ? updatedRider : partner)
            : [...merchantPartners, updatedRider];
        if (!saveMerchantCollection('kiryaMerchantPartners', nextPartners)) return;
        merchantPartners = nextPartners;
        resetAdminRiderForm();
        renderAdminRiderReview();
        renderMerchantPartners();
        populateMerchantAssignmentOptions();
        renderRiderPartnerOptions();
        refreshRiderWorkflow();
        renderAdminMarketplaceMap();
        renderAdminDemoMetrics();
        showToast(existing ? 'Rider record updated.' : 'Rider registered and awaiting verification.');
    });

    document.getElementById('adminRiderCancel').addEventListener('click', resetAdminRiderForm);
    document.getElementById('adminRiderSearch').addEventListener('input', renderAdminRiderReview);
    document.getElementById('adminRiderFilter').addEventListener('change', renderAdminRiderReview);
    tableBody.addEventListener('click', event => {
        const button = event.target.closest('button');
        if (!button || button.disabled) return;
        const riderId = button.dataset.riderEdit || button.dataset.riderDelete || button.dataset.partnerId;
        const rider = merchantPartners.find(record => String(record.id) === riderId);
        if (!rider) return;

        if (button.dataset.riderEdit) {
            editingAdminRiderId = rider.id;
            document.getElementById('adminRiderName').value = rider.name;
            document.getElementById('adminRiderPhone').value = rider.phone;
            document.getElementById('adminRiderEmail').value = rider.email;
            document.getElementById('adminRiderVehicle').value = rider.vehicle;
            document.getElementById('adminRiderArea').value = rider.area;
            document.getElementById('adminRiderFormTitle').textContent = `Edit ${rider.name}`;
            document.getElementById('adminRiderSubmit').textContent = 'Save changes';
            document.getElementById('adminRiderCancel').hidden = false;
            openLegacyFormDialog(form);
            document.getElementById('adminRiderName').focus();
            return;
        }

        if (button.dataset.adminRiderAction) {
            reviewAdminRider(rider.id, button.dataset.adminRiderAction);
            return;
        }

        if (button.dataset.riderDelete) {
            const hasActiveAssignments = merchantDeliveries.some(delivery =>
                riderOwnsDelivery(delivery, rider) && riderActiveStatuses.includes(delivery.status)
            );
            if (hasActiveAssignments) {
                showToast('Resolve active deliveries before removing this rider.');
                return;
            }
            if (!window.confirm(`Remove ${rider.name} from rider records?`)) return;
            const nextPartners = merchantPartners.filter(record => String(record.id) !== String(rider.id));
            if (!saveMerchantCollection('kiryaMerchantPartners', nextPartners)) return;
            merchantPartners = nextPartners;
            if (riderSelectedPartnerId !== null && String(riderSelectedPartnerId) === String(rider.id)) {
                stopRiderLocationTracking(rider.id);
            }
            if (String(editingAdminRiderId) === String(rider.id)) resetAdminRiderForm();
            renderAdminRiderReview();
            renderMerchantPartners();
            populateMerchantAssignmentOptions();
            renderRiderPartnerOptions();
            refreshRiderWorkflow();
            renderAdminMarketplaceMap();
            renderAdminDemoMetrics();
            showToast('Rider removed.');
        }
    });
    renderAdminRiderReview();
}

function renderAdminMarketplacePayouts() {
    const list = document.getElementById('adminMarketplacePayouts');
    if (!list) return;
    const search = (document.getElementById('adminPayoutSearch')?.value || '').trim().toLocaleLowerCase();
    const statusFilter = document.getElementById('adminPayoutFilter')?.value || 'all';
    const allDeliveries = merchantDeliveries.filter(delivery => delivery.marketplace)
        .sort((first, second) => Date.parse(second.updatedAt || '') - Date.parse(first.updatedAt || ''));
    adminPayoutRecordCount = allDeliveries.length;
    const navCount = document.querySelector('.admin-nav-item[data-section="payouts"] .admin-nav-badge');
    if (navCount) navCount.textContent = String(adminPayoutRecordCount);
    const deliveries = allDeliveries.filter(delivery =>
        (statusFilter === 'all' || (delivery.payoutStatus || 'not-eligible') === statusFilter) &&
        `${delivery.itemTitle || ''} ${delivery.order} ${delivery.driver} ${delivery.payoutStatus || ''}`.toLocaleLowerCase().includes(search)
    );
    const count = document.getElementById('adminPayoutCount');
    if (count) count.textContent = `${deliveries.length} ${deliveries.length === 1 ? 'commission' : 'commissions'}`;
    list.innerHTML = deliveries.length ? deliveries.map(delivery => `
      <tr>
        <td><strong>${escapeHtml(delivery.itemTitle || delivery.order)}</strong><small class="admin-table-area">${escapeHtml(delivery.order)}</small></td>
        <td>${escapeHtml(delivery.driver || '—')}</td>
        <td>${formatMerchantCurrency(delivery.commissionAmount || 0)}</td>
        <td><span class="status-badge ${delivery.payoutStatus === 'manually-recorded' ? 'success' : delivery.payoutStatus === 'pending' ? 'pending' : 'danger'}">${escapeHtml(delivery.payoutStatus || 'not-eligible')}</span>${delivery.payoutRecordedAt ? `<small class="admin-table-area">Recorded ${escapeHtml(new Date(delivery.payoutRecordedAt).toLocaleString())}</small>` : ''}</td>
        <td>${delivery.payoutStatus === 'pending' ? `<button class="mini-btn" type="button" data-marketplace-payout="${escapeHtml(delivery.id)}">Record manual payout</button>` : '—'}</td>
      </tr>`).join('') : '<tr><td colspan="5" class="empty-state">Marketplace commissions will appear after a rider is approved.</td></tr>';
}

function renderAdminStaffPayoutRequests() {
    const list = document.getElementById('adminStaffPayoutRequests');
    if (!list) return;
    list.innerHTML = adminStaffPayoutRequests.length ? adminStaffPayoutRequests.map(request => {
        const recipient = request.requestType === 'manual-payment'
            ? request.recipient
            : request.role === 'merchant'
            ? `Store ${request.merchantId || '—'}`
            : `Rider ${String(request.actorUid || '').slice(0, 8) || '—'}`;
        const details = request.orderId || request.account || request.phone || request.transactionId || request.note || '';
        return `<tr>
          <td><strong>${escapeHtml(recipient)}</strong><small class="admin-table-area">${escapeHtml(details)}</small></td>
          <td>${escapeHtml(request.requestType || '')} · ${escapeHtml(request.method || '')}</td>
          <td>${formatMerchantCurrency(request.amount || 0)}</td>
          <td><span class="status-badge ${request.status === 'pending_admin_review' ? 'pending' : ['paid', 'recorded'].includes(request.status) ? 'success' : 'danger'}">${escapeHtml(request.status || '')}</span></td>
          <td>${request.status === 'pending_admin_review'
            ? `<button class="mini-btn" type="button" data-staff-payout-review="paid" data-request-id="${escapeHtml(request.id)}">Record manual payment</button> <button class="mini-btn" type="button" data-staff-payout-review="rejected" data-request-id="${escapeHtml(request.id)}">Reject</button>`
            : escapeHtml(request.paymentReference || '—')}</td>
        </tr>`;
    }).join('') : '<tr><td colspan="5" class="empty-state">No merchant or rider payout requests are recorded in Firebase.</td></tr>';
}

async function loadAdminStaffPayoutRequests() {
    const list = document.getElementById('adminStaffPayoutRequests');
    if (list) list.innerHTML = '<tr><td colspan="5" class="empty-state">Loading payout requests…</td></tr>';
    try {
        const { listAdminStaffPayoutRequests } = await import('./modules/customer-auth.js');
        const result = await listAdminStaffPayoutRequests();
        adminStaffPayoutRequests = Array.isArray(result.requests) ? result.requests : [];
        renderAdminStaffPayoutRequests();
        return true;
    } catch (error) {
        console.error('Unable to load merchant and rider payout requests.', error);
        adminStaffPayoutRequests = [];
        if (list) list.innerHTML = `<tr><td colspan="5" class="empty-state">${escapeHtml(error.message || 'Payout requests could not be loaded.')}</td></tr>`;
        return false;
    }
}

function bindAdminStaffPayoutRequests() {
    const list = document.getElementById('adminStaffPayoutRequests');
    if (!list || list.dataset.bound === 'true') return;
    list.dataset.bound = 'true';
    list.addEventListener('click', event => {
        const button = event.target.closest('[data-staff-payout-review]');
        if (!button) return;
        const requestId = button.dataset.requestId;
        const decision = button.dataset.staffPayoutReview;
        const review = async reference => {
            const { reviewStaffPayoutRequest } = await import('./modules/customer-auth.js');
            await reviewStaffPayoutRequest({ requestId, decision, reference });
            await loadAdminStaffPayoutRequests();
            showToast(decision === 'paid'
                ? 'Manual payout recorded. The request is now marked paid.'
                : 'Payout request rejected.');
            return true;
        };
        if (decision === 'paid') {
            openFormModal({
                title: 'Record manual payout',
                description: 'Enter the transfer reference. This records a manual payment; it does not initiate a transfer.',
                fields: [actionField('reference', 'Payment reference', { required: true, maxLength: 120 })],
                onSave: values => review(values.reference)
            });
        } else {
            void review('').catch(error => {
                console.error('Unable to reject payout request.', error);
                showToast(error.message || 'The payout request could not be rejected.');
            });
        }
    });
}

function bindAdminPayoutFilters() {
    const search = document.getElementById('adminPayoutSearch');
    const filter = document.getElementById('adminPayoutFilter');
    if (search?.dataset.bound === 'true') return;
    if (!search || !filter) return;
    search.dataset.bound = 'true';
    search.addEventListener('input', renderAdminMarketplacePayouts);
    filter.addEventListener('change', renderAdminMarketplacePayouts);
}

function bindAdminSettingsManagement() {
    const form = document.getElementById('adminSettingsForm');
    if (!form || form.dataset.bound === 'true') return;
    form.dataset.bound = 'true';
    const deliveryFeeInput = document.getElementById('adminSettingDeliveryFee');
    const minimumOrderInput = document.getElementById('adminSettingMinimumOrder');
    const verificationInput = document.getElementById('adminSettingRiderVerification');
    const savedAt = document.getElementById('adminSettingsSavedAt');
    const applySettings = settings => {
        adminSettings = {
            deliveryFee: settings.deliveryFee,
            minimumOrder: settings.minimumOrder,
            requireRiderVerification: settings.requireRiderVerification
        };
        if (deliveryFeeInput) deliveryFeeInput.value = adminSettings.deliveryFee;
        if (minimumOrderInput) minimumOrderInput.value = adminSettings.minimumOrder;
        if (verificationInput) verificationInput.checked = adminSettings.requireRiderVerification;
    };
    applySettings(adminSettings);
    import('./modules/customer-auth.js').then(async auth => {
        try {
            const result = await auth.getPlatformSettings();
            applySettings(result.settings);
            if (savedAt) savedAt.textContent = result.updatedAt
                ? `Saved ${new Date(result.updatedAt).toLocaleString()}`
                : 'Using production defaults';
        } catch (error) {
            if (savedAt) savedAt.textContent = 'Cloud settings unavailable';
            showToast(error.message || 'Platform settings could not be loaded.');
        }
    }).catch(error => showToast(error.message || 'Cloud settings could not be initialized.'));
    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (!form.reportValidity()) return;
        const nextSettings = {
            deliveryFee: Number(deliveryFeeInput?.value),
            minimumOrder: Number(minimumOrderInput?.value),
            requireRiderVerification: Boolean(verificationInput?.checked)
        };
        if (![nextSettings.deliveryFee, nextSettings.minimumOrder].every(value => Number.isSafeInteger(value) && value >= 0)) {
            showToast('Delivery fee and minimum order must be zero or greater.');
            return;
        }
        try {
            const auth = await import('./modules/customer-auth.js');
            const result = await auth.savePlatformSettings(nextSettings);
            applySettings(result);
            if (savedAt) savedAt.textContent = `Saved ${new Date().toLocaleString()}`;
        } catch (error) {
            console.error('Unable to save platform settings.', error);
            showToast(error.message || 'Platform settings could not be saved.');
            return;
        }
        renderRiderAvailability();
        renderAdminRiderReview();
        renderMerchantPartners();
        populateMerchantAssignmentOptions();
        renderAdminMarketplaceMap();
        renderAdminDemoMetrics();
        showToast('Platform settings saved to Firebase.');
    });
}

function recordMarketplacePayout(deliveryId) {
    const delivery = merchantDeliveries.find(record => String(record.id) === String(deliveryId));
    if (!delivery?.marketplace || delivery.status !== 'delivered' || delivery.payoutStatus !== 'pending') {
        showToast('Only completed marketplace commissions can be recorded as paid.');
        return;
    }
    if (!confirm('This only records a manual payout that was completed outside the app. No money will be transferred. Continue?')) return;
    const now = new Date().toISOString();
    const nextDeliveries = merchantDeliveries.map(record => String(record.id) === String(delivery.id)
        ? {
            ...record,
            payoutStatus: 'manually-recorded',
            payoutRecordedAt: now,
            payoutRecordedBy: 'Platform admin',
            payoutHistory: [...(record.payoutHistory || []), { status: 'manually-recorded', at: now, actor: 'Platform admin' }]
        }
        : record
    );
    if (!saveMerchantCollection('kiryaMerchantDeliveries', nextDeliveries)) return;
    merchantDeliveries = nextDeliveries;
    renderAdminMarketplacePayouts();
    renderAdminMarketplaceAudit();
    renderMerchantMarketplaceNotifications();
    showToast('Manual payout record saved. The payout provider is not configured.');
}

function reviewAdminRider(partnerId, action) {
    const partner = merchantPartners.find(record => String(record.id) === String(partnerId));
    if (!partner) return;
    const hasActiveAssignments = merchantDeliveries.some(delivery =>
        riderOwnsDelivery(delivery, partner) && riderActiveStatuses.includes(delivery.status)
    );
    if (hasActiveAssignments && ['reject', 'suspend', 'reopen'].includes(action)) {
        showToast('An active delivery must be resolved before rejecting or suspending this rider.');
        return;
    }
    if (action === 'activate' && !riderIsVerified(partner)) {
        showToast('Verify this partner before reactivating the account.');
        return;
    }
    const reason = ['reject', 'suspend', 'reopen'].includes(action)
        ? prompt(`Reason for ${action}ing ${partner.name}:`)?.trim()
        : '';
    if (['reject', 'suspend', 'reopen'].includes(action) && !reason) {
        showToast('A reason is required for this rider review action.');
        return;
    }
    const now = new Date().toISOString();
    const statusChanges = {
        verify: { verificationStatus: 'verified', status: 'active', availability: 'off-duty' },
        reject: { verificationStatus: 'rejected', status: 'inactive', availability: 'off-duty' },
        reopen: { verificationStatus: 'pending', status: 'inactive', availability: 'off-duty' },
        suspend: { status: 'inactive', availability: 'off-duty' },
        activate: { status: 'active', availability: 'off-duty' }
    }[action];
    if (!statusChanges) return;
    const updatedPartners = merchantPartners.map(record => String(record.id) === String(partner.id)
        ? {
            ...record,
            ...statusChanges,
            updatedAt: now,
            adminAudit: [...(record.adminAudit || []), { action, at: now, actor: 'Platform admin', ...(reason ? { reason } : {}) }]
        }
        : record
    );
    if (!saveMerchantCollection('kiryaMerchantPartners', updatedPartners)) return;
    merchantPartners = updatedPartners;
    if (riderSelectedPartnerId !== null && String(riderSelectedPartnerId) === String(partner.id) && statusChanges.status === 'inactive') {
        stopRiderLocationTracking(partner.id);
    }
    renderAdminRiderReview();
    renderMerchantPartners();
    populateMerchantAssignmentOptions();
    renderRiderPartnerOptions();
    refreshRiderWorkflow();
    renderAdminMarketplaceMap();
    renderAdminDemoMetrics();
    showToast(`${partner.name}: ${action} recorded in the admin audit.`);
}

function reviewMarketplaceRequest(offerId, decision) {
    const offer = marketplaceOffers.find(record => String(record.id) === String(offerId));
    if (!offer || offer.status !== 'requested') {
        showToast('This request has already changed. Refresh the approval queue.');
        renderAdminMarketplaceRequests();
        return;
    }
    const now = new Date().toISOString();
    const partner = merchantPartners.find(record => String(record.id) === String(offer.requestedPartnerId));
    const rejectionReason = decision === 'reject'
        ? prompt(`Why are you rejecting the pickup request from ${offer.requestedPartnerName || 'this rider'}?`)?.trim()
        : '';
    if (decision === 'reject' && !rejectionReason) {
        showToast('A reason is required to reject a pickup request.');
        return;
    }
    if (decision === 'approve' && (!partner || partner.status !== 'active' || !riderIsVerified(partner) || partner.availability !== 'available')) {
        showToast(`The requesting rider is no longer active, available${isRiderVerificationRequired() ? ', and verified' : ''}.`);
        return;
    }
    if (decision === 'approve' && merchantDeliveries.some(delivery =>
        riderOwnsDelivery(delivery, partner) && riderActiveStatuses.includes(delivery.status)
    )) {
        showToast('This rider already has an active delivery. Reject this request so another rider can request it.');
        return;
    }
    const nextOffer = {
        ...offer,
        status: decision === 'approve' ? 'approved' : 'available',
        reviewedAt: now,
        reviewedBy: 'Platform admin',
        ...(decision === 'reject' ? { lastRejectedAt: now, lastRejectedBy: 'Platform admin', lastRejectedReason: rejectionReason } : {}),
        statusHistory: [...(offer.statusHistory || []), {
            status: decision === 'approve' ? 'approved' : 'rejected',
            at: now,
            actor: 'Platform admin',
            ...(rejectionReason ? { reason: rejectionReason } : {})
        }]
    };
    const nextOffers = marketplaceOffers.map(record => record.id === offer.id ? nextOffer : record);
    if (decision === 'approve') {
        const deliveryId = offer.id;
        if (merchantDeliveries.some(delivery => String(delivery.id) === String(deliveryId))) {
            showToast('A delivery record already exists for this marketplace item.');
            return;
        }
        const nextDeliveries = [...merchantDeliveries, {
            id: deliveryId,
            order: offer.orderNumber || `MAP-${offer.id}`,
            customer: offer.customerName || 'Marketplace customer',
            customerId: offer.customerId || null,
            address: offer.dropoffArea,
            driver: partner.name,
            phone: partner.phone,
            status: 'accepted',
            partnerId: partner.id,
            marketplace: true,
            marketplaceOfferId: offer.id,
            itemTitle: offer.title,
            itemDescription: offer.description,
            itemCategory: offer.category,
            commissionAmount: offer.commissionAmount,
            commissionStatus: 'locked',
            payoutStatus: 'not-eligible',
            vendorNoticeStatus: 'recorded-in-merchant-console',
            vendorNotifiedAt: now,
            merchantName: offer.vendorName,
            pickupAddress: offer.pickupAddress,
            pickupCoordinates: offer.pickupCoordinates,
            dropoffCoordinates: offer.dropoffCoordinates,
            pickupToDropoffKm: offer.pickupToDropoffKm,
            requestedAt: offer.requestedAt,
            assignedAt: now,
            updatedAt: now,
            statusHistory: [
                { status: 'requested', at: offer.requestedAt || now, actor: offer.requestedPartnerName || partner.name },
                { status: 'accepted', at: now, actor: 'Platform admin' },
                { status: 'vendor-notice-recorded', at: now, actor: 'Platform admin', deliveryMethod: 'merchant-console-record' }
            ]
        }];
        if (!saveMerchantCollections({ kiryaMarketplaceOffers: nextOffers, kiryaMerchantDeliveries: nextDeliveries })) return;
        marketplaceOffers = nextOffers;
        merchantDeliveries = nextDeliveries;
        refreshMerchantAfterRiderWrite({ deliveries: nextDeliveries });
        renderMerchantMarketplaceNotifications();
        showToast(`${partner.name} is approved. ${offer.vendorName} has been notified to expect pickup.`);
    } else if (saveMarketplaceOffers(nextOffers)) {
        renderMarketplaceMapOffers();
        renderAdminMarketplaceMap();
        showToast(`Request rejected. ${offer.title} is available for another rider.`);
    }
    renderAdminMarketplaceRequests();
    renderAdminMarketplaceAudit();
    renderAdminNav();
    renderAdminDemoMetrics();
}

function updateRiderPickupRoute(location) {
    const routeStatus = document.getElementById('riderPickupRouteStatus');
    const directions = document.getElementById('riderPickupDirections');
    if (!routeStatus || !directions) return;
    if (riderCurrentStep !== 1) {
        riderPickupRouteController?.abort();
        riderPickupRouteController = null;
        riderPickupRouteRequestId += 1;
        riderPickupRouteLayer?.remove();
        riderPickupRouteLayer = null;
        riderPickupLastRouteOrigin = null;
        riderPickupLastRouteAt = 0;
        directions.hidden = true;
        routeStatus.textContent = riderCurrentStep > 1
            ? 'Pickup confirmed. Follow the customer delivery address.'
            : 'Accept a delivery to see the route to pickup.';
        return;
    }
    if (!location) {
        riderPickupRouteController?.abort();
        riderPickupRouteController = null;
        riderPickupRouteRequestId += 1;
        riderPickupRouteLayer?.remove();
        riderPickupRouteLayer = null;
        riderPickupLastRouteOrigin = null;
        routeStatus.textContent = 'Waiting for your live GPS location to calculate the pickup route.';
        directions.hidden = true;
        return;
    }
    const activeDelivery = getRiderActiveDelivery(readRiderDeliveries() || [], riderCurrentPartner());
    const destination = activeDelivery?.marketplace ? activeDelivery.pickupCoordinates : merchantPickupCoordinates;
    const pickupAddress = activeDelivery?.marketplace ? activeDelivery.pickupAddress : merchantPickupAddress;
    if (!destination) {
        riderPickupRouteController?.abort();
        riderPickupRouteController = null;
        riderPickupRouteRequestId += 1;
        riderPickupLastRouteOrigin = null;
        routeStatus.textContent = pickupAddress
            ? `${pickupAddress} · business map pin not set`
            : 'Merchant pickup map location has not been set.';
        directions.hidden = true;
        riderPickupRouteLayer?.remove();
        riderPickupRouteLayer = null;
        return;
    }

    updateRiderPickupDestination();
    const destinationKey = `${destination.latitude},${destination.longitude}`;
    const destinationChanged = riderPickupLastRouteDestination !== destinationKey;
    if (destinationChanged) {
        riderPickupRouteController?.abort();
        riderPickupRouteController = null;
        riderPickupLastRouteOrigin = null;
        riderPickupLastRouteAt = 0;
        riderPickupLastRouteDestination = destinationKey;
    }
    directions.href = `https://www.google.com/maps/dir/?api=1&origin=${location.lat},${location.lng}&destination=${destination.latitude},${destination.longitude}&travelmode=driving`;
    directions.hidden = false;

    const now = Date.now();
    const movedMeters = riderPickupLastRouteOrigin
        ? distanceBetweenCoordinates(riderPickupLastRouteOrigin, location)
        : Infinity;
    if (riderPickupLastRouteOrigin && movedMeters < 75 && now - riderPickupLastRouteAt < 15000) return;

    riderPickupRouteController?.abort();
    const controller = new AbortController();
    riderPickupRouteController = controller;
    riderPickupLastRouteOrigin = { lat: location.lat, lng: location.lng };
    riderPickupLastRouteAt = now;
    const requestId = ++riderPickupRouteRequestId;
    routeStatus.textContent = 'Calculating route to pickup…';
    const routeUrl = `https://router.project-osrm.org/route/v1/driving/${location.lng},${location.lat};${destination.longitude},${destination.latitude}?overview=full&geometries=geojson&steps=false`;
    fetch(routeUrl, { signal: controller.signal }).then(response => {
        if (!response.ok) throw new Error(`Route request failed with status ${response.status}.`);
        return response.json();
    }).then(result => {
        if (requestId !== riderPickupRouteRequestId) return;
        const route = result.code === 'Ok' ? result.routes?.[0] : null;
        if (!route?.geometry?.coordinates?.length) throw new Error('No pickup route was returned.');
        const routeCoordinates = route.geometry.coordinates.map(([longitude, latitude]) => [latitude, longitude]);
        if (riderPickupRouteLayer) riderPickupRouteLayer.setLatLngs(routeCoordinates);
        else {
            riderPickupRouteLayer = L.polyline(routeCoordinates, { color: '#1676d2', weight: 5, opacity: 0.82 }).addTo(riderMap);
            riderMap.fitBounds(riderPickupRouteLayer.getBounds(), { padding: [40, 40], maxZoom: 15, animate: true });
        }
        const distanceKm = route.distance / 1000;
        const minutes = Math.max(1, Math.round(route.duration / 60));
        const durationText = minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} hr ${minutes % 60} min`;
        routeStatus.textContent = `${distanceKm.toFixed(distanceKm < 10 ? 1 : 0)} km · about ${durationText} to pickup`;
    }).catch(error => {
        if (error.name === 'AbortError' || requestId !== riderPickupRouteRequestId) return;
        console.error('Unable to calculate the rider pickup route.', error);
        routeStatus.textContent = 'Route estimate unavailable. Open directions for navigation.';
    }).finally(() => {
        if (requestId === riderPickupRouteRequestId) riderPickupRouteController = null;
    });
}

function updateRiderMapLocation(location) {
    const locationText = document.getElementById('riderStepLocation');
    if (locationText) locationText.textContent = location
        ? `GPS · ${location.latitude.toFixed(6)}, ${location.longitude.toFixed(6)}`
        : isRiderOnline ? 'Waiting for your live GPS location…' : 'Go online to share your live GPS location.';
    if (!location) {
        if (riderMarkerAnimationFrame !== null) {
            cancelAnimationFrame(riderMarkerAnimationFrame);
            riderMarkerAnimationFrame = null;
        }
        riderLocationMarker?.remove();
        riderLocationMarker = null;
        updateRiderPickupRoute(null);
        return;
    }
    if (!riderMap) return;
    const position = [location.latitude, location.longitude];
    if (!riderLocationMarker) {
        riderLocationMarker = L.marker(position, { icon: liveRiderMarkerIcon() })
            .addTo(riderMap)
            .bindPopup(`${escapeMerchantText(location.name)} · your live location`);
        riderMap.setView(position, 16);
    } else {
        if (riderMarkerAnimationFrame !== null) cancelAnimationFrame(riderMarkerAnimationFrame);
        const start = riderLocationMarker.getLatLng();
        const startedAt = performance.now();
        const duration = 900;
        const animateMarker = now => {
            const progress = Math.min((now - startedAt) / duration, 1);
            const easedProgress = 1 - (1 - progress) ** 2;
            riderLocationMarker?.setLatLng([
                start.lat + (location.latitude - start.lat) * easedProgress,
                start.lng + (location.longitude - start.lng) * easedProgress
            ]);
            if (progress < 1) riderMarkerAnimationFrame = requestAnimationFrame(animateMarker);
            else riderMarkerAnimationFrame = null;
        };
        riderMarkerAnimationFrame = requestAnimationFrame(animateMarker);
        riderMap.panTo(position, { animate: true, duration: 0.9 });
    }
    updateRiderPickupRoute(riderLocationMarker.getLatLng());
}

function updateMerchantRiderTrackingMap(locations) {
    if (!merchantRiderTrackingMap) return;
    const orderId = document.getElementById('merchantDeliveryOrder')?.value;
    const selectedOrder = merchantActiveOrders.find(order => order.id === orderId);
    const deliveryAddress = document.getElementById('merchantDeliveryAddress')?.value.trim() ||
        (selectedOrder ? merchantOrderDeliveryAddress(selectedOrder) : '');
    const editingDeliveryId = Number(document.getElementById('merchantDeliveryId')?.value) || null;
    const current = new Set();
    merchantPartners.filter(partner => partner.status === 'active' && partner.availability === 'available')
        .forEach(partner => {
        const location = partner?.status === 'active' && partner.availability === 'available'
            ? getFreshRiderLocation(locations, partner.id)
            : null;
        if (!location) return;
        const markerKey = String(partner.id);
        current.add(markerKey);
        const eligible = Boolean(selectedOrder && merchantOrderCanDispatch(selectedOrder) &&
            !merchantDeliveries.some(delivery => delivery.order === selectedOrder.id &&
                delivery.id !== editingDeliveryId && merchantActiveDeliveryStatuses.includes(delivery.status)) &&
            merchantPartnerIsEligible(partner, deliveryAddress, editingDeliveryId));
        const popup = `${escapeMerchantText(partner.name)} · online${selectedOrder
            ? `<br>${eligible ? `Select for ${escapeMerchantText(selectedOrder.id)}` : 'Not eligible for this order'}`
            : '<br>Choose a ready order to enable assignment'}`;
        const position = [location.latitude, location.longitude];
        const marker = merchantRiderTrackingMarkers.get(markerKey);
        if (marker) {
            marker.setLatLng(position);
            marker.setPopupContent(popup);
        } else {
            const riderMarker = L.marker(position, { icon: liveRiderMarkerIcon() })
                .addTo(merchantRiderTrackingMap)
                .bindPopup(popup);
            riderMarker.on('click', () => selectMerchantRiderFromMap(partner.id));
            merchantRiderTrackingMarkers.set(markerKey, riderMarker);
            if (merchantRiderTrackingMarkers.size === 1) merchantRiderTrackingMap.setView(position, 14);
        }
    });
    merchantRiderTrackingMarkers.forEach((marker, key) => {
        if (!current.has(key)) {
            marker.remove();
            merchantRiderTrackingMarkers.delete(key);
        }
    });
    const status = document.getElementById('merchantRiderLiveMapStatus');
    if (status) status.textContent = current.size
        ? `${current.size} online rider${current.size === 1 ? '' : 's'} sharing a recent GPS location. Choose an order above, select an eligible rider marker, then send the offer.`
        : 'Waiting for online riders to share a recent GPS location.';
}

function selectMerchantRiderFromMap(partnerId) {
    const partner = merchantPartners.find(record => record.id === partnerId);
    const orderId = document.getElementById('merchantDeliveryOrder').value;
    const order = merchantActiveOrders.find(record => record.id === orderId);
    const editingDeliveryId = Number(document.getElementById('merchantDeliveryId').value) || null;
    if (!order) {
        document.getElementById('merchantDeliveryOrder').focus();
        showToast('Choose a ready delivery order before selecting a rider on the map.');
        return;
    }
    if (!merchantOrderCanDispatch(order) || merchantDeliveries.some(delivery =>
        delivery.order === order.id && delivery.id !== editingDeliveryId &&
        merchantActiveDeliveryStatuses.includes(delivery.status)
    )) {
        showToast('This order is not available for rider assignment. Choose another ready order.');
        return;
    }
    const address = document.getElementById('merchantDeliveryAddress').value.trim();
    if (!partner || !merchantPartnerIsEligible(partner, address, editingDeliveryId)) {
        showToast('This rider is not eligible for the selected order.');
        return;
    }
    populateMerchantAssignmentPartners();
    const partnerSelect = document.getElementById('merchantDeliveryPartner');
    if (![...partnerSelect.options].some(option => option.value === String(partner.id))) {
        showToast('This rider is no longer available. Choose another rider.');
        return;
    }
    partnerSelect.value = String(partner.id);
    partnerSelect.dispatchEvent(new Event('change', { bubbles: true }));
    showToast(`${partner.name} selected for ${order.id}. Review and send the rider offer in the dispatch form.`);
    document.getElementById('merchantDeliveryForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function initializeCustomerTrackingMaps() {
    const list = document.getElementById('customerOrdersList');
    list?.querySelectorAll('[data-customer-order-map]').forEach(element => {
        const orderId = element.dataset.customerOrderMap;
        const order = customerTrackingOrders.find(record => record.id === orderId);
        if (!order || !order.deliveryId) return;
        const mapInstance = createTrackingMap(element);
        customerTrackingMaps.set(orderId, { map: mapInstance, marker: null, partnerId: order.partnerId });
        setTimeout(() => mapInstance.invalidateSize(), 0);
    });
}

function clearCustomerTrackingMaps() {
    customerTrackingMaps.forEach(record => record.map.remove());
    customerTrackingMaps.clear();
}

function updateCustomerTrackingMaps(locations) {
    customerTrackingMaps.forEach((record, orderId) => {
        const partner = merchantPartners.find(item => String(item.id) === String(record.partnerId));
        const location = partner?.status === 'active' && partner.availability === 'available'
            ? getFreshRiderLocation(locations, record.partnerId)
            : null;
        if (!location) {
            record.marker?.remove();
            record.marker = null;
            const status = [...document.querySelectorAll('[data-customer-order-map-status]')]
                .find(element => element.dataset.customerOrderMapStatus === orderId);
            if (status) status.textContent = 'Waiting for the assigned rider to share a recent GPS location.';
            return;
        }
        const position = [location.latitude, location.longitude];
        if (record.marker) {
            record.marker.setLatLng(position);
        } else {
            const order = customerTrackingOrders.find(item => item.id === orderId);
            const pickupAddress = order?.pickupAddress || merchantPickupAddress;
            record.marker = L.marker(position, { icon: liveRiderMarkerIcon() })
                .addTo(record.map)
                .bindPopup(`${escapeMerchantText(location.name)} · assigned rider${pickupAddress ? `<br>Pickup: ${escapeMerchantText(pickupAddress)}` : ''}`);
            record.map.setView(position, 15);
        }
        const status = [...document.querySelectorAll('[data-customer-order-map-status]')]
            .find(element => element.dataset.customerOrderMapStatus === orderId);
        if (status) status.textContent = location
            ? `Live location updated ${new Date(location.updatedAt).toLocaleTimeString()}.`
            : 'Waiting for the assigned rider to share a recent GPS location.';
    });
}

function refreshLiveRiderMaps() {
    const locations = readLiveRiderLocations();
    if (!locations) return;
    const partner = riderCurrentPartner();
    updateRiderMapLocation(partner?.status === 'active' && partner.availability === 'available'
        ? getFreshRiderLocation(locations, partner.id)
        : null);
    updateMerchantRiderTrackingMap(locations);
    updateCustomerTrackingMaps(locations);
    renderAdminMarketplaceMap();
}

function stopRiderLocationTracking(partnerId) {
    if (riderLocationWatchId !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(riderLocationWatchId);
        riderLocationWatchId = null;
    }
    const locations = readLiveRiderLocations();
    if (!locations) return;
    if (writeLiveRiderLocations(locations.filter(location => String(location.partnerId) !== String(partnerId)))) {
        updateRiderMapLocation(null);
        refreshLiveRiderMaps();
    }
}

function startRiderLocationTracking(partner) {
    if (riderLocationWatchId !== null || !partner) return;
    const status = document.getElementById('riderLocationStatus');
    if (!navigator.geolocation || !window.isSecureContext) {
        if (status) status.textContent = 'Live GPS requires location permission and a secure (HTTPS) connection.';
        showToast('Live rider tracking requires GPS permission and HTTPS.');
        return;
    }
    if (status) status.textContent = 'Waiting for GPS permission and location…';
    try {
        riderLocationWatchId = navigator.geolocation.watchPosition(position => {
            const currentPartner = riderCurrentPartner();
            if (!currentPartner || String(currentPartner.id) !== String(partner.id) ||
                currentPartner.availability !== 'available') {
                stopRiderLocationTracking(partner.id);
                return;
            }
            const location = {
                partnerId: partner.id,
                name: partner.name,
                latitude: position.coords.latitude,
                longitude: position.coords.longitude,
                updatedAt: new Date(position.timestamp || Date.now()).toISOString()
            };
            const locations = readLiveRiderLocations();
            if (!locations) return;
            const nextLocations = [
                ...locations.filter(record => String(record.partnerId) !== String(partner.id)),
                location
            ];
            if (!writeLiveRiderLocations(nextLocations)) return;
            if (status) status.textContent = `Sharing live location · updated ${new Date(location.updatedAt).toLocaleTimeString()}.`;
            refreshLiveRiderMaps();
        }, error => {
            console.error('Rider GPS tracking failed.', error);
            if (status) status.textContent = 'Live GPS unavailable. Check location permission and try again.';
            showToast('Rider GPS is unavailable. Location sharing has stopped.');
            riderLocationWatchId = null;
            setRiderAvailability(false, true);
        }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
        ensureLiveRiderMapRefresh();
    } catch (error) {
        console.error('Unable to start rider GPS tracking.', error);
        if (status) status.textContent = 'Live GPS could not start. Check browser location settings.';
        showToast('Rider GPS could not start. Location sharing has stopped.');
        setRiderAvailability(false, true);
    }
}

function readRiderDeliveries() {
    return readRiderCollection('kiryaMerchantDeliveries', merchantDeliveries);
}

function readRiderActiveOrders() {
    return readRiderCollection('kiryaMerchantActiveOrders', merchantActiveOrders);
}

function readRiderPastOrders() {
    return readRiderCollection('kiryaMerchantPastOrders', dummyPastOrders);
}

function riderCurrentPartner(partners = readRiderCollection('kiryaMerchantPartners', riderPartnerFallback)) {
    if (!partners) return null;
    return partners.find(partner => String(partner.id) === String(riderSelectedPartnerId)) ||
        partners.find(partner => partner.status === 'active') || null;
}

function riderOwnsDelivery(delivery, partner) {
    return Boolean(partner && (
        String(delivery.partnerId) === String(partner.id) ||
        merchantPhoneKey(delivery.phone || '') === merchantPhoneKey(partner.phone || '')
    ));
}

function setRiderAvailability(isAvailable, forceOffline = false) {
    const partners = readRiderCollection('kiryaMerchantPartners', riderPartnerFallback);
    const partner = riderCurrentPartner(partners);
    if (!partners || !partner || partner.status !== 'active' || !riderIsVerified(partner)) {
        showToast(`Only an active${isRiderVerificationRequired() ? ', verified' : ''} rider partner can go online.`);
        return false;
    }
    if (isAvailable && (!navigator.geolocation || !window.isSecureContext)) {
        showToast('Going online requires GPS support, location permission, and an HTTPS connection.');
        return false;
    }
    const deliveries = readRiderDeliveries();
    if (!deliveries) return false;
    const hasActiveDelivery = deliveries.some(delivery =>
        riderOwnsDelivery(delivery, partner) && riderActiveStatuses.includes(delivery.status)
    );
    if (!isAvailable && hasActiveDelivery && !forceOffline) {
        showToast('Complete the active delivery before going offline.');
        return false;
    }
    const updatedPartners = partners.map(record => String(record.id) === String(partner.id)
        ? { ...record, availability: isAvailable ? 'available' : 'off-duty', updatedAt: new Date().toISOString() }
        : record
    );
    if (!saveMerchantCollection('kiryaMerchantPartners', updatedPartners)) return false;
    refreshMerchantAfterRiderWrite({ partners: updatedPartners });
    riderSelectedPartnerId = partner.id;
    isRiderOnline = isAvailable;
    if (!isAvailable) stopRiderLocationTracking(partner.id);
    renderRiderAvailability();
    refreshRiderWorkflow();
    return true;
}

function renderRiderAvailability() {
    const button = document.getElementById('riderStatusToggle');
    const partner = riderCurrentPartner();
    if (!button || !partner) return;
    const isActive = partner.status === 'active' && riderIsVerified(partner) && partner.availability === 'available';
    isRiderOnline = isActive;
    const locationStatus = document.getElementById('riderLocationStatus');
    if (isActive) startRiderLocationTracking(partner);
    else if (locationStatus) locationStatus.textContent = 'Location sharing starts when you go online.';
    button.classList.toggle('online', isActive);
    button.classList.toggle('offline', !isActive);
    button.setAttribute('aria-pressed', String(isActive));
    button.querySelector('.status-text').textContent = isActive ? 'ONLINE' : 'GO ONLINE';
    button.querySelector('.status-dot').style.background = isActive ? '#019E81' : '#ff4757';
    const name = document.getElementById('riderHeaderName');
    if (name) name.textContent = partner.name;
    const vehicle = document.getElementById('riderVehicleSummary');
    if (vehicle) vehicle.textContent = partner.vehicle || 'Not recorded';
    const area = document.getElementById('riderAreaSummary');
    if (area) area.textContent = partner.area || 'Not recorded';
    const idleMessage = document.getElementById('riderIdleMsg');
    if (idleMessage && document.getElementById('riderDeliveryState').style.display !== 'none') return;
    if (idleMessage) idleMessage.textContent = isActive
        ? 'You are online. Browse nearby map offers and request a pickup.'
        : partner.status !== 'active' ? 'This partner account is inactive. Contact the merchant.'
            : isRiderVerificationRequired() && partner.verificationStatus !== 'verified' ? 'Admin verification is required before you can go online.'
                : 'Go online to request nearby pickups. Available jobs remain visible on the map.';
}

function refreshMerchantAfterRiderWrite({ partners, deliveries, activeOrders, pastOrders } = {}) {
    if (partners) merchantPartners = partners;
    if (deliveries) merchantDeliveries = deliveries;
    if (activeOrders) merchantActiveOrders = activeOrders;
    if (pastOrders) dummyPastOrders = pastOrders;
    if (partners || deliveries) {
        renderMerchantPartners();
        populateMerchantAssignmentOptions();
    }
    if (deliveries || activeOrders || pastOrders) {
        renderMerchantActiveOrders();
        if (merchantAssignedRidersScreen?.classList.contains('active')) renderMerchantDeliveries();
        renderMerchantMarketplaceNotifications();
        renderAdminMarketplacePayouts();
        renderAdminMarketplaceAudit();
        renderAdminDemoMetrics();
        updateMerchantOrderMetrics();
        renderCustomerOrders();
    }
    refreshLiveRiderMaps();
}

function renderRiderPartnerOptions() {
    const partners = readRiderCollection('kiryaMerchantPartners', riderPartnerFallback);
    const select = document.getElementById('riderPartnerSelect');
    if (!partners || !select) return;
    const eligiblePartners = partners.filter(partner => partner && Number.isInteger(partner.id) && typeof partner.name === 'string');
    if (!eligiblePartners.length) {
        select.innerHTML = '<option value="">No partner accounts found</option>';
        select.disabled = true;
        return;
    }
    select.disabled = false;
    select.innerHTML = eligiblePartners.map(partner =>
        `<option value="${escapeMerchantText(partner.id)}">${escapeMerchantText(partner.name)}${partner.status !== 'active' ? ' (inactive)' : isRiderVerificationRequired() && !riderIsVerified(partner) ? ' (verification pending)' : ''}</option>`
    ).join('');
    if (riderSelectedPartnerId === null) {
        try {
            riderSelectedPartnerId = localStorage.getItem('kiryaRiderPartnerId');
        } catch (error) {
            console.error('Unable to load the selected rider account.', error);
            showToast('Saved rider account selection could not be loaded.');
        }
    }
    const selected = eligiblePartners.find(partner => String(partner.id) === String(riderSelectedPartnerId)) ||
        eligiblePartners.find(partner => partner.status === 'active') || eligiblePartners[0];
    riderSelectedPartnerId = selected.id;
    select.value = String(selected.id);
    try {
        localStorage.setItem('kiryaRiderPartnerId', String(selected.id));
    } catch (error) {
        console.error('Unable to save the selected rider account.', error);
        showToast('Rider account selection could not be saved.');
    }
    renderRiderAvailability();
}

function setRiderTab(tab) {
    const riderScreen = document.getElementById('riderScreen');
    riderScreen.classList.toggle('rider-tab-secondary', tab !== 'home');
    document.querySelectorAll('#riderScreen [data-rider-tab]').forEach(button => {
        const active = button.dataset.riderTab === tab;
        button.classList.toggle('active', active);
        if (active) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
    });
    document.getElementById('riderOrdersView').hidden = tab !== 'orders';
    document.getElementById('riderEarningsView').hidden = tab !== 'earnings';
    document.getElementById('riderAccountView').hidden = tab !== 'account';
    if (tab === 'orders' || tab === 'earnings') refreshRiderWorkflow();
}

function initializeRiderWorkspace() {
    if (!riderWorkspaceInitialized) {
        riderWorkspaceInitialized = true;
        renderRiderPartnerOptions();
        document.querySelector('.rider-bottom-nav')?.addEventListener('click', event => {
            const button = event.target.closest('[data-rider-tab]');
            if (button) setRiderTab(button.dataset.riderTab);
        });
        document.getElementById('riderOrdersList')?.addEventListener('click', event => {
            const acceptButton = event.target.closest('[data-rider-accept]');
            if (acceptButton) {
                const deliveries = readRiderDeliveries();
                const offer = deliveries?.find(record => String(record.id) === acceptButton.dataset.riderAccept);
                if (offer) showRiderOffer(offer);
            }
            if (event.target.closest('[data-rider-go-home]')) setRiderTab('home');
        });
        document.getElementById('riderPartnerSelect')?.addEventListener('change', event => {
            const current = riderCurrentPartner();
            const deliveries = readRiderDeliveries();
            if (current && deliveries?.some(delivery =>
                riderOwnsDelivery(delivery, current) && riderActiveStatuses.includes(delivery.status)
            )) {
                event.target.value = String(current.id);
                showToast('Finish this rider’s active delivery before switching accounts.');
                return;
            }
            if (isRiderOnline && !setRiderAvailability(false)) return;
            riderSelectedPartnerId = Number(event.target.value);
            renderRiderPartnerOptions();
            refreshRiderWorkflow();
        });
        document.getElementById('riderSupportButton')?.addEventListener('click', () =>
            showToast('Contact your merchant dispatcher for rider account or delivery support.')
        );
        window.addEventListener('storage', event => {
            if (['kiryaMerchantPartners', 'kiryaMerchantDeliveries', 'kiryaMerchantActiveOrders', 'kiryaMerchantPastOrders'].includes(event.key)) {
                renderRiderPartnerOptions();
                refreshRiderWorkflow();
            }
        });
        riderPollTimer = setInterval(refreshRiderWorkflow, 3000);
    }
    initRiderMap();
    setTimeout(() => riderMap?.invalidateSize(), 100);
    setRiderTab('home');
    refreshRiderWorkflow();
}

function getRiderActiveDelivery(deliveries, partner) {
    return deliveries.find(delivery =>
        riderOwnsDelivery(delivery, partner) && riderActiveStatuses.includes(delivery.status)
    ) || null;
}

function renderRiderOrders(deliveries, partner, activeDelivery) {
    const list = document.getElementById('riderOrdersList');
    const count = document.getElementById('riderOrderCount');
    const badge = document.getElementById('riderOrdersBadge');
    if (!list || !count || !badge) return;
    const riderOrders = deliveries
        .filter(delivery => riderOwnsDelivery(delivery, partner))
        .sort((first, second) => Date.parse(second.updatedAt || second.assignedAt || '') - Date.parse(first.updatedAt || first.assignedAt || ''));
    const outstandingOffers = riderOrders.filter(delivery =>
        delivery.status === 'offered' && (!delivery.offerExpiresAt || Date.parse(delivery.offerExpiresAt) > Date.now())
    ).length;
    count.textContent = String(riderOrders.length);
    badge.textContent = String(outstandingOffers);
    badge.hidden = outstandingOffers === 0;
    list.innerHTML = riderOrders.length ? riderOrders.map(delivery => {
        const linkedOrder = readRiderActiveOrders()?.find(order => order.id === delivery.order) ||
            readRiderPastOrders()?.find(order => order.id === delivery.order);
        const isOffer = delivery.status === 'offered' && (!delivery.offerExpiresAt || Date.parse(delivery.offerExpiresAt) > Date.now());
        const isCurrent = activeDelivery && activeDelivery.id === delivery.id;
        const statusLabel = delivery.status === 'in-transit' ? 'On the way' :
            delivery.status === 'picked-up' ? 'Picked up' :
                delivery.status === 'delivered' ? 'Delivered' :
                    delivery.status === 'offered' && !isOffer ? 'Offer expired' :
                        delivery.status[0].toUpperCase() + delivery.status.slice(1);
        return `<article class="rider-order-card">
          <div class="rider-order-card-top"><span>${escapeMerchantText(delivery.order)}</span><span class="rider-order-status">${escapeMerchantText(statusLabel)}</span></div>
          <p>${escapeMerchantText(linkedOrder?.merchant || 'Merchant')}${linkedOrder?.items ? `<br>${escapeMerchantText(linkedOrder.items)}` : ''}<br>Deliver to ${escapeMerchantText(delivery.customer)} · ${escapeMerchantText(delivery.address)}</p>
          ${delivery.statusHistory?.at(-1)?.reason ? `<p>Reason: ${escapeMerchantText(delivery.statusHistory.at(-1).reason)}</p>` : ''}
          ${isOffer && !activeDelivery ? isRiderOnline
            ? `<button type="button" data-rider-accept="${escapeMerchantText(delivery.id)}">Review delivery offer</button>`
            : '<p class="rider-order-status">Go online to review this offer.</p>' : ''}
          ${isCurrent ? '<button type="button" data-rider-go-home>Continue current delivery</button>' : ''}
        </article>`;
    }).join('') : '<div class="rider-empty-state">No delivery offers yet. Stay online and ask the merchant to assign a ready delivery order.</div>';
}

function renderRiderEarnings(deliveries, partner) {
    const completed = deliveries.filter(delivery =>
        riderOwnsDelivery(delivery, partner) && delivery.status === 'delivered' &&
        new Date(delivery.updatedAt || delivery.assignedAt).toDateString() === new Date().toDateString()
    );
    const completedCount = deliveries.filter(delivery =>
        riderOwnsDelivery(delivery, partner) && delivery.status === 'delivered'
    ).length;
    const commissionEarned = completed.reduce((total, delivery) => total + Number(delivery.commissionAmount || 0), 0);
    document.getElementById('riderTripsToday').textContent = String(completed.length);
    document.getElementById('riderCompletedSummary').textContent = `${completedCount} completed deliveries · marketplace commissions only`;
    document.getElementById('riderEarningsToday').textContent = formatMerchantCurrency(commissionEarned);
    document.getElementById('riderEarningsSummary').textContent = `${formatMerchantCurrency(commissionEarned)} earned today`;
    const earningsList = document.getElementById('riderEarningsList');
    earningsList.innerHTML = completed.length ? completed.map(delivery =>
        `<article class="rider-earning-card"><div class="rider-earning-card-top"><span>${escapeMerchantText(delivery.itemTitle || delivery.order)}</span><span>Delivered</span></div><p>Completed ${escapeMerchantText(new Date(delivery.updatedAt || delivery.assignedAt).toLocaleString())}.</p>${delivery.commissionAmount ? `<strong>${formatMerchantCurrency(delivery.commissionAmount)} commission</strong>` : '<p>Commission not recorded for this delivery.</p>'}</article>`
    ).join('') : '<div class="rider-empty-state">No completed deliveries today. Completed trip history will appear here.</div>';
}

function renderRiderCurrentDelivery(delivery, partner) {
    const deliveryState = document.getElementById('riderDeliveryState');
    const dashboardState = document.getElementById('riderDashboardState');
    const idleMessage = document.getElementById('riderIdleMsg');
    if (!delivery) {
        deliveryState.style.display = 'none';
        dashboardState.style.display = 'block';
        riderCurrentStep = 0;
        riderRenderedDeliveryKey = null;
        updateRiderPickupRoute(riderLocationMarker?.getLatLng() || null);
        return;
    }
    const order = readRiderActiveOrders()?.find(record => record.id === delivery.order);
    const deliveryKey = `${delivery.id}:${delivery.status}`;
    deliveryState.style.display = 'block';
    dashboardState.style.display = 'none';
    riderCurrentStep = delivery.status === 'accepted' || delivery.status === 'assigned' ? 1 : 2;
    document.getElementById('riderCurrentOrderNumber').textContent = delivery.order;
    const marketplaceDetails = document.getElementById('riderMarketplaceDeliveryDetails');
    marketplaceDetails.hidden = !delivery.marketplace;
    marketplaceDetails.textContent = delivery.marketplace
        ? `${delivery.itemTitle} · ${formatMerchantCurrency(delivery.commissionAmount)} commission · approved by admin`
        : '';
    document.getElementById('riderStepRiderName').textContent = partner.name;
    document.getElementById('riderStepRider').classList.toggle('active', isRiderOnline);
    document.getElementById('riderStepRider').style.opacity = isRiderOnline ? '1' : '0.55';
    document.getElementById('riderPickupName').textContent = delivery.marketplace
        ? delivery.merchantName || 'Marketplace vendor'
        : merchantProfile.name || order?.merchant || 'Merchant';
    document.getElementById('riderPickupAddress').textContent = delivery.marketplace
        ? delivery.pickupAddress || 'Pickup address not recorded'
        : merchantPickupAddress || delivery.pickupAddress || order?.pickupAddress || 'Pickup address not recorded';
    const businessCall = document.getElementById('riderPickupContact');
    const businessPhone = String(delivery.marketplace ? '' : merchantProfile.phone || '').replace(/[^\d+]/g, '');
    businessCall.href = businessPhone ? `tel:${businessPhone}` : '#';
    businessCall.hidden = !businessPhone;
    document.getElementById('riderCustomerName').textContent = delivery.marketplace ? 'Delivery drop-off' : delivery.customer || 'Customer';
    document.getElementById('riderDropoffAddress').textContent = delivery.marketplace
        ? `${delivery.address} · approximately ${Number(delivery.pickupToDropoffKm).toFixed(1)} km from pickup`
        : delivery.address;
    const customerDirections = document.getElementById('riderDropoffDirections');
    const customerMapLink = normalizeGoogleMapsLink(delivery.deliveryNavigationLink || order?.deliveryNavigationLink || '');
    customerDirections.href = customerMapLink || '#';
    customerDirections.hidden = !customerMapLink;
    const callLink = document.getElementById('riderCustomerCall');
    const phone = String(delivery.customerPhone || '').replace(/[^\d+]/g, '');
    callLink.href = phone ? `tel:${phone}` : '#';
    callLink.hidden = !phone;
    const atPickup = riderCurrentStep === 1;
    updateRiderPickupRoute(riderLocationMarker?.getLatLng() || null);
    document.getElementById('riderStepPickup').classList.toggle('active', atPickup);
    document.getElementById('riderStepPickup').style.opacity = atPickup ? '1' : '0.55';
    document.getElementById('riderStepDropoff').classList.toggle('active', !atPickup);
    if (riderRenderedDeliveryKey !== deliveryKey) {
        resetSwipeButton(atPickup ? 'CONFIRM PICKUP' : 'CONFIRM DELIVERY');
        riderRenderedDeliveryKey = deliveryKey;
    }
    if (idleMessage) idleMessage.textContent = `${partner.name} · ${delivery.status === 'in-transit' ? 'In transit' : delivery.status === 'picked-up' ? 'Picked up' : 'Accepted'}`;
}

function refreshRiderWorkflow() {
    if (!riderWorkspaceInitialized && !document.getElementById('riderScreen').classList.contains('active')) return;
    const partners = readRiderCollection('kiryaMerchantPartners', riderPartnerFallback);
    const deliveries = readRiderDeliveries();
    const partner = riderCurrentPartner(partners);
    if (!partners || !deliveries || !partner) return;
    const activeDelivery = getRiderActiveDelivery(deliveries, partner);
    renderRiderAvailability();
    renderRiderCurrentDelivery(activeDelivery, partner);
    renderRiderOrders(deliveries, partner, activeDelivery);
    renderRiderEarnings(deliveries, partner);
    renderMarketplaceMapOffers();
    const pendingOffer = deliveries.find(delivery => String(delivery.id) === String(riderPendingOfferId));
    const pendingOfferIsValid = pendingOffer?.status === 'offered' &&
        riderOwnsDelivery(pendingOffer, partner) &&
        (!pendingOffer.offerExpiresAt || Date.parse(pendingOffer.offerExpiresAt) > Date.now());
    if (!isRiderOnline || activeDelivery || (riderPendingOfferId && !pendingOfferIsValid)) {
        clearInterval(riderOrderTimer);
        document.getElementById('riderOrderModal').classList.remove('active');
        riderPendingOfferId = null;
    }
    if (isRiderOnline && !activeDelivery) triggerRiderOrder();
}

function showRiderOffer(delivery) {
    riderPendingOfferId = delivery.id;
    const order = readRiderActiveOrders()?.find(record => record.id === delivery.order);
    document.getElementById('riderOfferOrderNumber').textContent = delivery.order;
    document.getElementById('riderOfferMerchant').textContent = merchantProfile.name || order?.merchant || 'Merchant';
    document.getElementById('riderOfferPickup').textContent = merchantPickupAddress || delivery.pickupAddress || order?.pickupAddress || 'Pickup address not recorded';
    document.getElementById('riderOfferCustomer').textContent = delivery.customer || 'Customer';
    document.getElementById('riderOfferAddress').textContent = delivery.address;
    document.getElementById('riderOfferItems').textContent = order?.items || '';
    document.getElementById('riderOrderModal').classList.add('active');
    const timerFill = document.getElementById('riderTimerFill');
    const deadline = Date.parse(delivery.offerExpiresAt || '') || Date.now() + 5 * 60 * 1000;
    clearInterval(riderOrderTimer);
    const updateTimer = () => {
        const remaining = Math.max(0, deadline - Date.now());
        timerFill.style.width = `${Math.min(100, remaining / (5 * 60 * 1000) * 100)}%`;
        if (remaining === 0) {
            clearInterval(riderOrderTimer);
            riderPendingOfferId = null;
            document.getElementById('riderOrderModal').classList.remove('active');
            showToast('This delivery offer expired. The merchant can reassign it.');
            refreshRiderWorkflow();
        }
    };
    updateTimer();
    riderOrderTimer = setInterval(updateTimer, 1000);
}

function updateRiderDelivery(deliveryId, nextStatus, reason = '') {
    const partner = riderCurrentPartner();
    const deliveries = readRiderDeliveries();
    if (!partner || !deliveries) return false;
    const delivery = deliveries.find(record => String(record.id) === String(deliveryId));
    if (!delivery || !riderOwnsDelivery(delivery, partner)) {
        showToast('This delivery is no longer assigned to the selected rider.');
        return false;
    }
    const transitions = {
        accepted: ['picked-up'],
        assigned: ['picked-up'],
        'picked-up': ['in-transit'],
        'in-transit': ['delivered']
    };
    if (!transitions[delivery.status]?.includes(nextStatus)) {
        showToast('This delivery has changed. Refresh the rider workspace and try again.');
        return false;
    }
    const now = new Date().toISOString();
    const confirmationStep = nextStatus === 'picked-up' ? 'pickup' : nextStatus === 'delivered' ? 'dropoff' : null;
    const statusEvent = {
        status: nextStatus,
        at: now,
        actor: partner.name,
        ...(confirmationStep ? { riderAttestation: `${confirmationStep} confirmed by rider` } : {})
    };
    const updatedDelivery = {
        ...delivery,
        status: nextStatus,
        updatedAt: now,
        ...(delivery.marketplace && confirmationStep === 'dropoff' ? { commissionStatus: 'earned', payoutStatus: 'pending' } : {}),
        ...(confirmationStep ? {
            riderAttestations: [...(delivery.riderAttestations || []), {
                step: confirmationStep,
                method: 'rider-confirmation',
                actor: partner.name,
                recordedAt: now
            }]
        } : {}),
        statusHistory: [...(delivery.statusHistory || []), statusEvent]
    };
    const nextDeliveries = deliveries.map(record => record.id === delivery.id ? updatedDelivery : record);
    const collections = { kiryaMerchantDeliveries: nextDeliveries };
    if (delivery.marketplace && nextStatus === 'delivered') {
        collections.kiryaMarketplaceOffers = marketplaceOffers.map(offer => String(offer.id) === String(delivery.marketplaceOfferId)
            ? {
                ...offer,
                status: 'delivered',
                completedAt: now,
                statusHistory: [...(offer.statusHistory || []), { status: 'delivered', at: now, actor: partner.name }]
            }
            : offer
        );
    }
    if (nextStatus === 'delivered') {
        const orders = readRiderActiveOrders();
        const pastOrders = readRiderPastOrders();
        if (!orders || !pastOrders) return false;
        const order = orders.find(record => record.id === delivery.order);
        if (order) {
            const updatedOrder = {
                ...order,
                status: 'Delivered',
                statusColor: '#019E81',
                date: `Today, ${order.received || new Date(now).toLocaleTimeString('en-UG', { hour: 'numeric', minute: '2-digit' })}`,
                deliveredAt: now,
                statusHistory: [...(order.statusHistory || []), {
                    status: 'Delivered',
                    at: now,
                    actor: partner.name
                }]
            };
            collections.kiryaMerchantActiveOrders = orders.filter(record => record.id !== order.id);
            collections.kiryaMerchantPastOrders = [updatedOrder, ...pastOrders];
        }
    }
    if (!saveMerchantCollections(collections)) return false;
    if (collections.kiryaMarketplaceOffers) {
        marketplaceOffers = collections.kiryaMarketplaceOffers;
        renderMarketplaceMapOffers();
    }
    refreshMerchantAfterRiderWrite({
        deliveries: nextDeliveries,
        ...(collections.kiryaMerchantActiveOrders ? { activeOrders: collections.kiryaMerchantActiveOrders } : {}),
        ...(collections.kiryaMerchantPastOrders ? { pastOrders: collections.kiryaMerchantPastOrders } : {})
    });
    document.getElementById('riderOrderModal').classList.remove('active');
    riderPendingOfferId = null;
    refreshRiderWorkflow();
    showToast(nextStatus === 'delivered' ? 'Delivery completed and customer order updated.' :
        nextStatus === 'picked-up' ? 'Pickup confirmed. Continue to the customer.' : 'Delivery marked in transit.');
    return true;
}

function acceptRiderDelivery(deliveryId) {
    if (!deliveryId || !isRiderOnline) {
        showToast('Go online before accepting a delivery offer.');
        return;
    }
    const deliveries = readRiderDeliveries();
    const partner = riderCurrentPartner();
    const delivery = deliveries?.find(record => String(record.id) === String(deliveryId));
    if (!delivery || !partner || delivery.status !== 'offered' || !riderOwnsDelivery(delivery, partner)) {
        showToast('This offer is no longer available for this rider.');
        refreshRiderWorkflow();
        return;
    }
    if (delivery.offerExpiresAt && Date.parse(delivery.offerExpiresAt) <= Date.now()) {
        showToast('This delivery offer expired. The merchant can reassign it.');
        refreshRiderWorkflow();
        return;
    }
    if (deliveries.some(record => riderOwnsDelivery(record, partner) && riderActiveStatuses.includes(record.status))) {
        showToast('Complete your current delivery before accepting another offer.');
        return;
    }
    const now = new Date().toISOString();
    const updated = {
        ...delivery,
        status: 'accepted',
        updatedAt: now,
        acceptedAt: now,
        statusHistory: [...(delivery.statusHistory || []), { status: 'accepted', at: now, actor: partner.name }]
    };
    const nextDeliveries = deliveries.map(record => record.id === delivery.id ? updated : record);
    if (!saveMerchantCollection('kiryaMerchantDeliveries', nextDeliveries)) return;
    refreshMerchantAfterRiderWrite({ deliveries: nextDeliveries });
    clearInterval(riderOrderTimer);
    document.getElementById('riderOrderModal').classList.remove('active');
    riderPendingOfferId = null;
    setRiderTab('home');
    refreshRiderWorkflow();
    showToast(`Delivery ${delivery.order} accepted.`);
}

function declineRiderDelivery() {
    if (!riderPendingOfferId) return;
    const reason = prompt('Why are you declining this delivery offer?')?.trim();
    if (!reason) {
        showToast('A reason is required to decline the offer.');
        return;
    }
    const deliveries = readRiderDeliveries();
    const partner = riderCurrentPartner();
    const delivery = deliveries?.find(record => String(record.id) === String(riderPendingOfferId));
    if (!deliveries || !partner || !delivery || delivery.status !== 'offered' || !riderOwnsDelivery(delivery, partner)) {
        showToast('This delivery offer is no longer available.');
        refreshRiderWorkflow();
        return;
    }
    if (delivery.offerExpiresAt && Date.parse(delivery.offerExpiresAt) <= Date.now()) {
        showToast('This delivery offer expired. The merchant can reassign it.');
        refreshRiderWorkflow();
        return;
    }
    const now = new Date().toISOString();
    const updated = {
        ...delivery,
        status: 'declined',
        updatedAt: now,
        declineReason: reason,
        statusHistory: [...(delivery.statusHistory || []), { status: 'declined', at: now, actor: partner.name, reason }]
    };
    const nextDeliveries = deliveries.map(record => record.id === delivery.id ? updated : record);
    if (!saveMerchantCollection('kiryaMerchantDeliveries', nextDeliveries)) return;
    refreshMerchantAfterRiderWrite({ deliveries: nextDeliveries });
    clearInterval(riderOrderTimer);
    document.getElementById('riderOrderModal').classList.remove('active');
    riderPendingOfferId = null;
    refreshRiderWorkflow();
    showToast('Offer declined. The merchant can assign another rider.');
}

function initRiderMap() {
    if(riderMap) return;
    
    // Use open, no-key map layers for a professional rider view.
        const streetLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
            attribution: '&copy; OpenStreetMap contributors &copy; Esri',
            maxZoom: 19
    });
    const cycleLayer = L.tileLayer('https://{s}.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors &copy; CyclOSM',
      subdomains: 'abc',
      maxZoom: 20
    });
    const satelliteLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { attribution: 'Tiles &copy; Esri', maxZoom: 19 });

    riderMap = L.map('riderMap', { zoomControl: false, layers: [streetLayer] }).setView([0, 0], 2);

    const baseMaps = {
        "Street View": streetLayer,
        "Cycle Map": cycleLayer,
        "Satellite": satelliteLayer
    };
    L.control.layers(baseMaps, null, { position: 'bottomright' }).addTo(riderMap);
    refreshLiveRiderMaps();
    renderMarketplaceMapOffers();
}

function initMerchantRiderTrackingMap() {
    const element = document.getElementById('merchantRiderLiveMap');
    if (!element || merchantRiderTrackingMap) return;
    merchantRiderTrackingMap = createTrackingMap(element);
    if (merchantPickupCoordinates) {
        merchantRiderTrackingMap.setView([merchantPickupCoordinates.latitude, merchantPickupCoordinates.longitude], 14);
    }
    updateMerchantPickupMarkers();
}

function toggleRiderStatus() {
    setRiderAvailability(!isRiderOnline);
}

function triggerRiderOrder() {
    if (!isRiderOnline || riderPendingOfferId !== null) return;
    const partner = riderCurrentPartner();
    const deliveries = readRiderDeliveries();
    if (!partner || !deliveries || getRiderActiveDelivery(deliveries, partner)) return;
    const offer = deliveries.find(delivery =>
        delivery.status === 'offered' && riderOwnsDelivery(delivery, partner) &&
        (!delivery.offerExpiresAt || Date.parse(delivery.offerExpiresAt) > Date.now())
    );
    if (offer) showRiderOffer(offer);
}

document.getElementById('riderDeclineBtn').addEventListener('click', () => {
    declineRiderDelivery();
});

document.getElementById('riderAcceptBtn').addEventListener('click', () => {
    acceptRiderDelivery(riderPendingOfferId);
});

function resetSwipeButton(text) {
    const container = document.getElementById('riderSwipeBtn');
    const knob = document.getElementById('riderSwipeKnob');
    const textEl = document.getElementById('riderSwipeText');
    
    container.classList.remove('completed');
    knob.style.transform = 'translateX(0)';
    textEl.textContent = text;
    textEl.style.opacity = '1';
    
    // Basic drag logic (simplified for click/drag simulation)
    let isDragging = false;
    let startX = 0;
    
    const onStart = (e) => {
        isDragging = true;
        startX = e.type.includes('touch') ? e.touches[0].clientX : e.clientX;
    };
    
    const onMove = (e) => {
        if(!isDragging) return;
        const clientX = e.type.includes('touch') ? e.touches[0].clientX : e.clientX;
        let delta = clientX - startX;
        const maxDrag = container.clientWidth - knob.clientWidth - 8;
        if(delta < 0) delta = 0;
        if(delta > maxDrag) delta = maxDrag;
        knob.style.transform = `translateX(${delta}px)`;
        textEl.style.opacity = 1 - (delta / maxDrag);
        
        if(delta >= maxDrag - 5) {
            isDragging = false;
            completeSwipe();
        }
    };
    
    const onEnd = () => {
        if(!isDragging) return;
        isDragging = false;
        knob.style.transform = 'translateX(0)';
        textEl.style.opacity = '1';
    };
    
    knob.onmousedown = onStart;
    knob.ontouchstart = onStart;
    window.onmousemove = onMove;
    window.ontouchmove = onMove;
    window.onmouseup = onEnd;
    window.ontouchend = onEnd;
}

function completeSwipe() {
    const container = document.getElementById('riderSwipeBtn');
    const knob = document.getElementById('riderSwipeKnob');
    container.classList.add('completed');
    knob.style.transform = `translateX(${container.clientWidth - knob.clientWidth - 8}px)`;
    const partner = riderCurrentPartner();
    const deliveries = readRiderDeliveries();
    const delivery = deliveries && partner ? getRiderActiveDelivery(deliveries, partner) : null;
    if (!delivery) {
        showToast('Your active delivery could not be found. Refresh and try again.');
        refreshRiderWorkflow();
        return;
    }
    const nextStatus = delivery.status === 'accepted' || delivery.status === 'assigned'
        ? 'picked-up'
        : delivery.status === 'picked-up' ? 'in-transit' : 'delivered';
    window.setTimeout(() => updateRiderDelivery(delivery.id, nextStatus), 300);
}

document.getElementById('riderStatusToggle').addEventListener('click', toggleRiderStatus);

function initMerchantCharts() {
    if (dailySalesChartInstance) dailySalesChartInstance.destroy();
    if (topItemsChartInstance) topItemsChartInstance.destroy();
    if (orderStatusChartInstance) orderStatusChartInstance.destroy();
    if (menuAvailabilityChartInstance) menuAvailabilityChartInstance.destroy();
    dailySalesChartInstance = null;
    topItemsChartInstance = null;
    orderStatusChartInstance = null;
    menuAvailabilityChartInstance = null;

    const salesCtx = document.getElementById('dailySalesChart')?.getContext('2d');
    const itemsCtx = document.getElementById('topItemsChart')?.getContext('2d');
    const orderStatusCtx = document.getElementById('orderStatusChart')?.getContext('2d');
    const menuAvailabilityCtx = document.getElementById('menuAvailabilityChart')?.getContext('2d');

    if (!salesCtx || !itemsCtx || !orderStatusCtx || !menuAvailabilityCtx) return;
    const analytics = getMerchantAnalyticsSnapshot();

    dailySalesChartInstance = new Chart(salesCtx, {
        type: 'bar',
        data: {
            labels: analytics.valueLabels,
            datasets: [{
                label: 'Order value (UGX)',
                data: analytics.values,
                backgroundColor: ['#e2a529', '#15966f', '#d9534f'],
                borderRadius: 5
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                y: {
                    beginAtZero: true,
                    ticks: {
                        callback: function(value, index, values) {
                            return 'UGX ' + value / 1000 + 'k';
                        }
                    }
                }
            },
            plugins: {
                legend: {
                    display: false
                }
            }
        }
    });

    const pieLegendOptions = {
        position: 'left',
        labels: { boxWidth: 8, boxHeight: 8, padding: 10, usePointStyle: true }
    };

    topItemsChartInstance = new Chart(itemsCtx, {
        type: 'doughnut',
        data: {
            labels: analytics.categoryLabels,
            datasets: [{
                label: 'Menu items',
                data: analytics.categoryValues,
                backgroundColor: ['#FFBF42', '#ff4757', '#2ed573', '#1e90ff'],
                hoverOffset: 4
            }]
        },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: pieLegendOptions }         }
    });

    orderStatusChartInstance = new Chart(orderStatusCtx, {
        type: 'pie',
        data: {
            labels: analytics.statusLabels,
            datasets: [{
                data: analytics.statusValues,
                backgroundColor: ['#e2a529', '#315e9f', '#15966f', '#1b8f78', '#d9534f'],
                borderWidth: 0
            }]
        },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: pieLegendOptions } }
    });

    const availableMenuItems = merchantMenuItems.filter(item => item.active).length;
    menuAvailabilityChartInstance = new Chart(menuAvailabilityCtx, {
        type: 'pie',
        data: {
            labels: ['Available', 'Unavailable'],
            datasets: [{
                data: [availableMenuItems, merchantMenuItems.length - availableMenuItems],
                backgroundColor: ['#15966f', '#cbd5d1'],
                borderWidth: 0
            }]
        },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: pieLegendOptions } }
    });
}

// --- Merchant tools ---
/* Merchant Menu Logic */
const merchantMenuScreen = document.getElementById('merchantMenuScreen');
const merchantAddMenuBtn = document.getElementById('merchantAddMenuBtn');
const merchantEditItemScreen = document.getElementById('merchantEditItemScreen');

let merchantMenuItems = [];

merchantMenuItems = loadMerchantCollection('kiryaMerchantMenu', merchantMenuItems, item =>
    item && Number.isInteger(item.id) && typeof item.name === 'string' &&
    Number.isFinite(item.price) && item.price > 0 && typeof item.active === 'boolean'
);
renderAdminNav();
loadCustomerDeliveryLocationDirectory().catch(error => {
    console.error('Unable to load delivery locations from the cloud.', error);
});
loadCustomerCategories().catch(error => {
    console.error('Unable to load customer categories from the cloud.', error);
});

function escapeMerchantText(value) {
    return String(value ?? '').replace(/[&<>"']/g, character => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    })[character]);
}

function formatOrderItems(items) {
    if (!Array.isArray(items)) return '';
    return items.map(item => {
        const addons = Array.isArray(item.addons) && item.addons.length
            ? ` (+ ${item.addons.map(addon => escapeMerchantText(addon.name)).join(', ')})`
            : '';
        return `${item.quantity} × ${escapeMerchantText(item.name)}${addons}`;
    }).join(', ');
}

function formatMerchantCurrency(value) {
    return `UGX ${Number(value).toLocaleString('en-UG')}`;
}

function getOrderQueueProjection(status) {
    const queue = {
        new: ['Merchant prep', 'Accept / start preparation'],
        preparing: ['Merchant prep', 'Mark ready'],
        ready: ['Rider offer', 'Dispatch rider'],
        offered: ['Rider offer', 'Await rider response'],
        accepted: ['Rider task', 'Arrived at store'],
        arrived: ['Rider task', 'Confirm pickup'],
        'picked-up': ['Rider task', 'Start delivery'],
        'in-transit': ['Rider task', 'Mark delivered'],
        delivered: ['Completed', 'Closed'],
        cancelled: ['Closed', 'Closed'],
        failed: ['Admin exception', 'Review exception']
    }[status] || ['Admin exception', 'Review exception'];
    return { queueLabel: queue[0], nextAction: queue[1] };
}

function loadMerchantCollection(key, fallback, isValidRecord) {
    try {
        const saved = localStorage.getItem(key);
        if (!saved) return fallback.map(record => ({ ...record }));
        const records = JSON.parse(saved);
        if (!Array.isArray(records) || !records.every(isValidRecord)) {
            throw new Error(`Saved ${key} data has an invalid format.`);
        }
        return records;
    } catch (error) {
        console.error(`Unable to load merchant data for ${key}.`, error);
        showToast('Could not load saved merchant data; using sample records.');
        return fallback.map(record => ({ ...record }));
    }
}

function saveMerchantCollection(key, records) {
    try {
        localStorage.setItem(key, JSON.stringify(records));
        return true;
    } catch (error) {
        console.error(`Unable to save merchant data for ${key}.`, error);
        showToast('Changes could not be saved in this browser.');
        return false;
    }
}

function saveMerchantCollections(collections) {
    const previousValues = new Map();
    const savedKeys = [];
    try {
        for (const key of Object.keys(collections)) previousValues.set(key, localStorage.getItem(key));
        for (const [key, records] of Object.entries(collections)) {
            localStorage.setItem(key, JSON.stringify(records));
            savedKeys.push(key);
        }
        return true;
    } catch (error) {
        console.error('Unable to save related merchant records.', error);
        for (const key of savedKeys.reverse()) {
            try {
                const previousValue = previousValues.get(key);
                if (previousValue === null) localStorage.removeItem(key);
                else localStorage.setItem(key, previousValue);
            } catch (rollbackError) {
                console.error(`Unable to restore merchant data for ${key}.`, rollbackError);
            }
        }
        showToast('Changes could not be saved in this browser.');
        return false;
    }
}

const merchantRecordPageSize = 10;
const merchantRecordPages = { customers: 1, partners: 1, deliveries: 1 };
const notifiedOverdueDeliveries = new Set();

function paginateMerchantRecords(type, records) {
    const pageCount = Math.max(1, Math.ceil(records.length / merchantRecordPageSize));
    merchantRecordPages[type] = Math.min(merchantRecordPages[type], pageCount);
    const page = merchantRecordPages[type];
    const start = (page - 1) * merchantRecordPageSize;
    const section = type === 'partners' ? 'Partner' : type === 'customers' ? 'Customer' : 'Delivery';
    document.getElementById(`merchant${section}PageInfo`).textContent =
        records.length ? `Showing ${start + 1}-${Math.min(start + merchantRecordPageSize, records.length)} of ${records.length}` : 'No records';
    document.getElementById(`merchant${section}Prev`).disabled = page <= 1;
    document.getElementById(`merchant${section}Next`).disabled = page >= pageCount;
    return records.slice(start, start + merchantRecordPageSize);
}

function exportMerchantRecords(filename, records, columns) {
    const csv = [
        columns.map(([, label]) => label),
        ...records.map(record => columns.map(([key]) => {
            const value = record[key] ?? '';
            return typeof value === 'object' ? JSON.stringify(value) : value;
        }))
    ].map(row => row.map(value => `"${String(value).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
}

function merchantPhoneKey(phone) {
    return String(phone || '').replace(/\D/g, '');
}

function updateMerchantMenuCount() {
    const count = document.getElementById('merchantAvailableMenuCount');
    const availableCount = merchantMenuItems.filter(item => item.active).length;
    if (count) count.textContent = `${availableCount} / ${merchantMenuItems.length}`;
    if (menuAvailabilityChartInstance) {
        menuAvailabilityChartInstance.data.datasets[0].data = [availableCount, merchantMenuItems.length - availableCount];
        menuAvailabilityChartInstance.update();
    }
    if (dailySalesChartInstance || topItemsChartInstance || orderStatusChartInstance) updateMerchantAnalytics();
}

updateMerchantMenuCount();

function renderMerchantMenuItems() {
    const list = document.getElementById('merchantMenuList');
    if(!list) return;
    updateMerchantMenuCount();
    list.innerHTML = '';
    const search = document.getElementById('merchantMenuSearch').value.trim().toLowerCase();
    const filteredItems = merchantMenuItems.filter(item =>
        `${item.name} ${item.category || ''} ${item.description || ''}`.toLowerCase().includes(search)
    );

    if (filteredItems.length === 0) {
        list.innerHTML = '<div class="merchant-record-empty">No menu items match your search.</div>';
        return;
    }

    filteredItems.forEach(item => {
        const div = document.createElement('div');
        div.className = 'menu-mgmt-item';
        const photoSource = getProductPhotoSource(item.image);
        const productImage = photoSource
            ? `<img src="${escapeMerchantText(photoSource)}" alt="" loading="lazy">`
            : escapeMerchantText(item.img || '');
        const approvalLabel = item.approvalStatus === 'pending_approval'
            ? 'Pending Admin approval'
            : item.inStock === true ? 'In stock' : 'Out of stock';
        div.innerHTML = `
            <button class="menu-mgmt-edit" type="button" aria-label="Edit ${escapeMerchantText(item.name)}">
            <div class="menu-mgmt-info">
                <div class="menu-mgmt-img">${productImage}</div>
                <div class="menu-mgmt-text">
                    <div class="menu-mgmt-name">${escapeMerchantText(item.name)}</div>
                    <div class="menu-mgmt-price">${formatMerchantCurrency(item.price)}</div>
                    <div class="menu-mgmt-category">${escapeMerchantText(item.category || 'Other')} · ${approvalLabel}</div>
                    <div class="menu-mgmt-description">${escapeMerchantText(item.description)}</div>
                </div>
            </div>
            </button>
            <button class="menu-mgmt-toggle ${item.inStock === true ? 'active' : ''}" type="button" aria-label="${item.inStock === true ? 'Mark out of stock' : 'Mark in stock'}: ${escapeMerchantText(item.name)}" aria-pressed="${item.inStock === true}"></button>
        `;
        
        div.querySelector('.menu-mgmt-toggle').addEventListener('click', async (e) => {
            e.stopPropagation();
            const toggle = e.currentTarget;
            const dataItem = merchantMenuItems.find(i => i.id === item.id);
            if (!dataItem) return;
            toggle.disabled = true;
            try {
                const { setMerchantMenuItemAvailability, listMerchantMenu } =
                    await import('./modules/customer-auth.js');
                await setMerchantMenuItemAvailability('', dataItem.id, dataItem.inStock !== true);
                merchantMenuItems = await listMerchantMenu();
                renderMerchantMenuItems();
                showToast(`${item.name} stock status updated.`);
            } catch (error) {
                console.error('Unable to change menu stock status.', error);
                showToast(error.message || 'The stock status could not be saved.');
                toggle.disabled = false;
            }
        });
        
        div.querySelector('.menu-mgmt-edit').addEventListener('click', () => {
            openSectionAction('merchantDish', `Edit ${item.name}`, merchantMenuScreen,
                'merchant-menu', 'Changes are saved to Firebase; unapproved dishes remain hidden from customers.', {
                    itemId: item.id,
                    initialValues: {
                        name: item.name,
                        category: item.category,
                        price: item.price,
                        addons: (item.addons || []).map(addon => `${addon.name}=${addon.price}`).join('; '),
                        image: item.image || '',
                        description: item.description || ''
                    }
                });
        });

        list.appendChild(div);
    });
}

async function loadMerchantGlobalMenuTemplates() {
    const select = document.getElementById('editItemTemplate');
    if (!select) return;
    select.replaceChildren(new Option('Add custom item', ''));
    try {
        const api = await import('./modules/customer-auth.js');
        const result = await api.listMerchantGlobalMenuCatalog();
        merchantGlobalMenuTemplates = Array.isArray(result.items) ? result.items : [];
        merchantGlobalMenuTemplates.forEach(item => {
            select.add(new Option(`${item.category ? `${item.category} · ` : ''}${item.name}`, item.id));
        });
    } catch (error) {
        console.warn('Global menu templates could not be loaded.', error);
    }
}

document.getElementById('editItemTemplate')?.addEventListener('change', event => {
    const template = merchantGlobalMenuTemplates.find(item => item.id === event.target.value);
    if (!template) return;
    document.getElementById('editItemName').value = template.name;
    document.getElementById('editItemCategory').value = template.category;
    document.getElementById('editItemPrice').value = template.suggestedPrice || '';
    document.getElementById('editItemDescription').value = template.description || '';
    document.getElementById('editItemImage').value = template.image || '';
    document.getElementById('editItemImg').value = template.emoji || '';
    updateMerchantImagePreview(template.image || '');
});

function openEditItemScreen(itemId) {
    const titleEl = document.getElementById('editItemTitle');
    const nameInput = document.getElementById('editItemName');
    const priceInput = document.getElementById('editItemPrice');
    const imgInput = document.getElementById('editItemImg');
    const imageInput = document.getElementById('editItemImage');
    const imageFileInput = document.getElementById('editItemImageFile');
    const photoUploadStatus = document.getElementById('merchantProductPhotoUploadStatus');
    const descriptionInput = document.getElementById('editItemDescription');
    const ingredientsInput = document.getElementById('editItemIngredients');
    const categoryInput = document.getElementById('editItemCategory');
    const idInput = document.getElementById('editItemId');
    const deleteBtn = document.getElementById('deleteItemBtn');
    populateUnifiedCategoryDropdowns(categoryInput.value);
    void loadMerchantGlobalMenuTemplates();

    if (itemId === null) { // Add mode
        titleEl.textContent = 'Add New Item';
        nameInput.value = '';
        priceInput.value = '';
        imgInput.value = '';
        imageInput.value = '';
        imageFileInput.value = '';
        photoUploadStatus.textContent = 'JPEG, PNG, or WebP. Photos larger than 1 MB are compressed automatically.';
        descriptionInput.value = '';
        ingredientsInput.value = '';
        categoryInput.value = 'Other';
        idInput.value = '';
        deleteBtn.style.display = 'none';
    } else { // Edit mode
        const item = merchantMenuItems.find(i => i.id === itemId);
        if (!item) return;
        titleEl.textContent = 'Edit Item';
        nameInput.value = item.name;
        priceInput.value = item.price;
        imgInput.value = item.img;
        imageInput.value = item.image || '';
        imageFileInput.value = '';
        photoUploadStatus.textContent = 'JPEG, PNG, or WebP. Photos larger than 1 MB are compressed automatically.';
        descriptionInput.value = item.description || '';
        ingredientsInput.value = item.ingredients || '';
        categoryInput.value = item.category || 'Other';
        idInput.value = item.id;
        deleteBtn.style.display = 'block';
    }
    updateMerchantImagePreview(imageInput.value);
    merchantEditItemScreen.classList.add('active');
    nameInput.focus();
}

function updateMerchantImagePreview(imageUrl) {
    const preview = document.getElementById('merchantImagePreview');
    const status = document.getElementById('merchantImagePreviewStatus');
    if (!preview || !status) return;
    preview.querySelector('img')?.remove();
    const trimmedUrl = imageUrl.trim();
    if (!trimmedUrl) {
        status.textContent = 'Image preview appears here';
        preview.classList.remove('has-image', 'image-error');
        return;
    }
    if (!isValidProductPhotoUrl(trimmedUrl)) {
        status.textContent = 'Use an HTTP(S) image URL, a relative path, or upload a photo.';
        preview.classList.remove('has-image');
        preview.classList.add('image-error');
        return;
    }
    const image = document.createElement('img');
    image.alt = 'Menu item preview';
    image.onload = () => {
        status.textContent = '';
        preview.classList.add('has-image');
        preview.classList.remove('image-error');
    };
    image.onerror = () => {
        image.remove();
        status.textContent = 'Image could not be loaded. Check the URL.';
        preview.classList.remove('has-image');
        preview.classList.add('image-error');
    };
    image.src = trimmedUrl;
    preview.appendChild(image);
}

async function renderMerchantGlobalMenuBrowser(query = '') {
    const list = document.getElementById('merchantGlobalMenuList');
    if (!list) return;
    list.innerHTML = '<p class="merchant-record-empty">Loading approved menu items…</p>';
    try {
        const api = await import('./modules/customer-auth.js');
        const result = await api.listMerchantGlobalMenuCatalog();
        merchantGlobalMenuTemplates = Array.isArray(result.items) ? result.items : [];
        const normalizedQuery = query.trim().toLocaleLowerCase();
        const items = merchantGlobalMenuTemplates.filter(item =>
            `${item.name} ${item.category} ${item.description || ''}`.toLocaleLowerCase().includes(normalizedQuery)
        );
        list.innerHTML = items.length ? items.map(item => `
          <article class="merchant-global-menu-card">
            ${item.image ? `<img src="${escapeMerchantText(item.image)}" alt="${escapeMerchantText(item.name)}" loading="lazy">` : `<span class="merchant-global-menu-emoji">${escapeMerchantText(item.emoji || '🍽️')}</span>`}
            <div><strong>${escapeMerchantText(item.name)}</strong><small>${escapeMerchantText(item.category)}</small><p>${escapeMerchantText(item.description || '')}</p></div>
            <div class="merchant-global-menu-card-action">
              <strong>${formatMerchantCurrency(Number(item.suggestedPrice) || 0)}</strong>
              <button class="merchant-button-primary" type="button" data-add-global-template="${escapeMerchantText(item.id)}">Add with store price</button>
            </div>
          </article>`).join('') : '<p class="merchant-record-empty">No approved global menu items match your search.</p>';
    } catch (error) {
        list.innerHTML = `<p class="merchant-record-empty">${escapeMerchantText(error.message || 'Global menu items could not be loaded.')}</p>`;
    }
}

function openMerchantMenu() {
    setMerchantNavView('menu');
    merchantMenuScreen.classList.add('active');
    renderMerchantMenuItems();
    void refreshMerchantMenuFromFirebase();
}

async function refreshMerchantMenuFromFirebase() {
    const status = document.getElementById('merchantMenuSyncStatus');
    try {
        const { listMerchantMenu } = await import('./modules/customer-auth.js');
        merchantMenuItems = await listMerchantMenu();
        renderMerchantMenuItems();
        if (status) status.textContent = `${merchantMenuItems.length} menu item${merchantMenuItems.length === 1 ? '' : 's'} loaded from Firebase. Pending items stay hidden from customers until approved.`;
    } catch (error) {
        console.error('Unable to sync the merchant menu.', error);
        if (status) status.textContent = error.message || 'The menu could not be loaded from Firebase.';
    }
}

function openMerchantNewItem() {
    [merchantKioskScreen, merchantMenuScreen, merchantEditItemScreen, merchantOrdersScreen, merchantActiveOrdersScreen]
        .forEach(screen => screen?.classList.remove('active'));
    setMerchantNavView('menu');
    merchantMenuScreen?.classList.add('active');
    openEditItemScreen(null);
    setMerchantNavOpen(false);
}

if(merchantAddMenuBtn) merchantAddMenuBtn.addEventListener('click', openMerchantNewItem);
const merchantBrowseGlobalMenuBtn = document.getElementById('merchantBrowseGlobalMenuBtn');
const merchantAddCustomMenuBtn = document.getElementById('merchantAddCustomMenuBtn');
const merchantGlobalMenuBrowser = document.getElementById('merchantGlobalMenuBrowser');
merchantBrowseGlobalMenuBtn?.addEventListener('click', () => {
    if (!merchantGlobalMenuBrowser) return;
    merchantGlobalMenuBrowser.hidden = !merchantGlobalMenuBrowser.hidden;
    merchantBrowseGlobalMenuBtn.textContent = merchantGlobalMenuBrowser.hidden ? 'Browse global menu' : 'Hide global menu';
    if (!merchantGlobalMenuBrowser.hidden) void renderMerchantGlobalMenuBrowser();
});
merchantAddCustomMenuBtn?.addEventListener('click', openMerchantNewItem);
document.getElementById('merchantGlobalMenuSearch')?.addEventListener('input', event =>
    void renderMerchantGlobalMenuBrowser(event.target.value)
);
document.getElementById('merchantGlobalMenuList')?.addEventListener('click', async event => {
    const button = event.target.closest('[data-add-global-template]');
    if (!button) return;
    const template = merchantGlobalMenuTemplates.find(item => item.id === button.dataset.addGlobalTemplate);
    if (!template) return;
    const price = window.prompt(
        `Enter your store price for ${template.name} (UGX):`,
        String(template.suggestedPrice || '')
    );
    const numericPrice = Number(String(price || '').replace(/,/g, '').trim());
    if (!Number.isSafeInteger(numericPrice) || numericPrice < 1) {
        if (price !== null) showToast('Enter a valid whole UGX store price.');
        return;
    }
    button.disabled = true;
    try {
        const api = await import('./modules/customer-auth.js');
        await api.addMerchantMenuFromGlobalItem(template.id, numericPrice, template.addons || []);
        await refreshMerchantMenuFromFirebase();
        showToast(`${template.name} added with your store price.`);
    } catch (error) {
        button.disabled = false;
        showToast(error.message || 'The menu item could not be added.');
    }
});
document.getElementById('merchantMenuSearch').addEventListener('input', renderMerchantMenuItems);
document.getElementById('editItemImage').addEventListener('input', event => updateMerchantImagePreview(event.target.value));
bindProductPhotoUpload({
    inputId: 'editItemImageFile',
    imageInputId: 'editItemImage',
    statusId: 'merchantProductPhotoUploadStatus',
    saveButtonId: 'saveItemBtn',
    updatePreview: updateMerchantImagePreview
});

document.getElementById('saveItemBtn').addEventListener('click', async () => {
    const id = document.getElementById('editItemId').value;
    const name = document.getElementById('editItemName').value;
    const price = parseFloat(document.getElementById('editItemPrice').value);
    const img = document.getElementById('editItemImg').value;
    const image = document.getElementById('editItemImage').value.trim();
    const description = document.getElementById('editItemDescription').value.trim();
    const ingredients = document.getElementById('editItemIngredients').value.trim();
    const category = document.getElementById('editItemCategory').value;
    const imageInput = document.getElementById('editItemImage');

    if (!name.trim() || !Number.isFinite(price) || price <= 0 || price % 500 !== 0) { showToast('Enter an item name and a price in 500 UGX increments.'); return; }
    if (!isValidProductPhotoUrl(imageInput.value)) {
        imageInput.focus();
        showToast('Enter an HTTP(S) image URL, a valid relative path, or upload a photo.');
        return;
    }

    if (id) { // Update existing
        try {
            const item = merchantMenuItems.find(i => i.id === String(id) || i.id === Number(id));
            if (item) {
                const api = await import('./modules/customer-auth.js');
                await api.saveMerchantMenuItem({
                    itemId: item.id,
                    name: name.trim(),
                    category,
                    price: Math.round(price),
                    description,
                    image,
                    addons: Array.isArray(item.addons) ? item.addons : [],
                    inStock: item.inStock !== false,
                    active: item.active !== false
                });
                await refreshMerchantMenuFromFirebase();
                updateMerchantImagePreview('');
                document.getElementById('merchantProductPhotoUploadStatus').textContent = 'JPEG, PNG, or WebP. Photos larger than 1 MB are compressed automatically.';
                merchantEditItemScreen.classList.remove('active');
                showToast('Menu item updated successfully.');
                return;
            }
        } catch (error) {
            showToast(error.message || 'The custom menu item could not be updated.');
            return;
        }
    } else { // Add new
        const templateId = document.getElementById('editItemTemplate')?.value || '';
        if (templateId) {
            try {
                const api = await import('./modules/customer-auth.js');
                await api.addMerchantMenuFromGlobalItem(templateId, Math.round(price), []);
                await refreshMerchantMenuFromFirebase();
                updateMerchantImagePreview('');
                document.getElementById('merchantProductPhotoUploadStatus').textContent = 'JPEG, PNG, or WebP. Photos larger than 1 MB are compressed automatically.';
                merchantEditItemScreen.classList.remove('active');
                showToast('Global menu item added with your store price.');
                return;
            } catch (error) {
                showToast(error.message || 'The global menu item could not be added.');
                return;
            }
        }
        try {
            const api = await import('./modules/customer-auth.js');
            await api.saveMerchantMenuItem({
                name: name.trim(),
                category,
                price: Math.round(price),
                description,
                image,
                addons: [],
                inStock: true,
                active: true
            });
            await refreshMerchantMenuFromFirebase();
            updateMerchantImagePreview('');
            document.getElementById('merchantProductPhotoUploadStatus').textContent = 'JPEG, PNG, or WebP. Photos larger than 1 MB are compressed automatically.';
            merchantEditItemScreen.classList.remove('active');
            showToast('Custom menu item submitted for Admin approval.');
            return;
        } catch (error) {
            showToast(error.message || 'The custom menu item could not be submitted.');
            return;
        }
    }
    saveMerchantCollection('kiryaMerchantMenu', merchantMenuItems);
    renderMerchantMenuItems();
    updateMerchantAnalytics();
    updateMerchantImagePreview('');
    document.getElementById('merchantProductPhotoUploadStatus').textContent = 'JPEG, PNG, or WebP. Photos larger than 1 MB are compressed automatically.';
    merchantEditItemScreen.classList.remove('active');
    showToast('Menu updated successfully!');
});

document.getElementById('deleteItemBtn').addEventListener('click', async () => {
    const id = document.getElementById('editItemId').value;
    if (id && confirm('Are you sure you want to delete this item?')) {
        try {
            const api = await import('./modules/customer-auth.js');
            await api.deleteMerchantMenuItem('', id);
            await refreshMerchantMenuFromFirebase();
            merchantEditItemScreen.classList.remove('active');
            showToast('Item deleted.');
        } catch (error) {
            showToast(error.message || 'Item could not be deleted.');
        }
    }
});

/* Merchant Past Orders Logic */
const merchantOrdersScreen = document.getElementById('merchantOrdersScreen');
const merchantActiveOrdersScreen = document.getElementById('merchantActiveOrdersScreen');
const merchantCustomersScreen = document.getElementById('merchantCustomersScreen');
const merchantDeliveryScreen = document.getElementById('merchantDeliveryScreen');
const merchantAssignedRidersScreen = document.getElementById('merchantAssignedRidersScreen');
const merchantOrdersList = document.getElementById('merchantOrdersList');
const merchantPortalScreen = document.getElementById('shopPortalScreen');
const merchantProfileScreen = document.getElementById('merchantProfileScreen');
const merchantHeaderNavToggles = document.querySelectorAll('[data-merchant-nav-toggle]');
const merchantSidebarBackdrop = document.getElementById('merchantSidebarBackdrop');
const merchantSidebar = document.getElementById('merchantSidebar');
const merchantSidebarClose = document.getElementById('merchantSidebarClose');
const merchantSidebarNav = document.querySelector('.merchant-side-nav');
const merchantMobileBottomNav = document.getElementById('merchantMobileBottomNav');
const merchantMobileMoreSheet = document.getElementById('merchantMobileMoreSheet');
const merchantMobileMoreBackdrop = document.getElementById('merchantMobileMoreBackdrop');
const merchantMobileMoreToggle = document.getElementById('merchantMobileMoreToggle');
const merchantStoreToggleBtn = document.getElementById('merchantStoreToggleBtn');
const merchantStoreStatusIndicator = document.getElementById('merchantStoreStatusIndicator');
const merchantKioskScreen = document.getElementById('merchantKioskScreen');
const merchantEarningsScreen = document.getElementById('merchantEarningsScreen');
const merchantReviewsScreen = document.getElementById('merchantReviewsScreen');
const merchantKioskCartJump = document.getElementById('merchantKioskCartJump');
let merchantStoreIsOpen = false;

function loadMerchantPickupAddress() {
    try {
        const saved = localStorage.getItem('kiryaMerchantPickupAddress');
        if (saved === null) return '';
        const address = JSON.parse(saved);
        if (typeof address !== 'string') throw new Error('Saved pickup address is not text.');
        return address;
    } catch (error) {
        console.error('Unable to load the merchant pickup address.', error);
        showToast('Saved rider pickup location could not be loaded.');
        return '';
    }
}

function loadMerchantProfile() {
    const fallback = { name: '', category: '', phone: '', serviceAreas: [], deliveryFee: 0, minimumOrder: 0, prepTimeMinutes: 30, weeklyHours: {} };
    try {
        const saved = localStorage.getItem('kiryaMerchantProfile');
        if (saved === null) return fallback;
        const profile = JSON.parse(saved);
        if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
            throw new Error('Saved merchant profile is invalid.');
        }
        return {
            name: typeof profile.name === 'string' && profile.name.trim() ? profile.name.trim() : fallback.name,
            category: ['Restaurant', 'Pharmacy', 'Bar', 'Grocery', 'Retail', 'Other'].includes(profile.category) ? profile.category : fallback.category,
            phone: typeof profile.phone === 'string' ? profile.phone : '',
            address: typeof profile.address === 'string' ? profile.address : '',
            location: getVendorLocationNode(profile.location)
                ? {
                    region: profile.location.region,
                    district: profile.location.district,
                    town: profile.location.town,
                    landmark: profile.location.landmark,
                    directions: typeof profile.location.directions === 'string' ? profile.location.directions : ''
                }
                : null,
            serviceAreas: Array.isArray(profile.serviceAreas)
                ? profile.serviceAreas.filter(area => getAllVendorServiceAreaIds().includes(area))
                : [],
            deliveryFee: Number.isSafeInteger(profile.deliveryFee) ? profile.deliveryFee : 0,
            minimumOrder: Number.isSafeInteger(profile.minimumOrder) ? profile.minimumOrder : 0,
            prepTimeMinutes: Number.isSafeInteger(profile.prepTimeMinutes) ? profile.prepTimeMinutes : 30,
            weeklyHours: profile.weeklyHours && typeof profile.weeklyHours === 'object' ? profile.weeklyHours : {}
        };
    } catch (error) {
        console.error('Unable to load the merchant profile.', error);
        showToast('Saved business profile could not be loaded.');
        return fallback;
    }
}

function getVendorLocationNode(location) {
    if (!location) return null;
    const region = getDeliveryLocationHierarchy().find(option => option.name === location.region);
    const district = region?.districts.find(option => option.name === location.district);
    const town = district?.towns.find(option => option.name === location.town);
    if (!town?.landmarks.includes(location.landmark)) return null;
    return { region, district, town };
}

function getAllVendorServiceAreaIds() {
    return getDeliveryLocationHierarchy().flatMap(region =>
        region.districts.flatMap(district =>
            district.towns.map(town => getVendorLocationId(region.name, district.name, town.name))
        )
    );
}

function setVendorLocationSelect(select, placeholder, options, selectedValue = '') {
    select.replaceChildren(new Option(placeholder, ''));
    options.forEach(option => select.add(new Option(option.name, option.name)));
    select.disabled = options.length === 0;
    select.value = options.some(option => option.name === selectedValue) ? selectedValue : '';
}

function populateVendorLocationFields(location = {}) {
    const regionSelect = document.getElementById('merchantLocationRegion');
    const districtSelect = document.getElementById('merchantLocationDistrict');
    const townSelect = document.getElementById('merchantLocationTown');
    const landmarkSelect = document.getElementById('merchantLocationLandmark');
    const hierarchy = getDeliveryLocationHierarchy();
    setVendorLocationSelect(regionSelect, 'Choose region', hierarchy, location.region);
    const region = hierarchy.find(option => option.name === regionSelect.value);
    setVendorLocationSelect(districtSelect, 'Choose district', region?.districts || [], location.district);
    const district = region?.districts.find(option => option.name === districtSelect.value);
    setVendorLocationSelect(townSelect, 'Choose town or city', district?.towns || [], location.town);
    const town = district?.towns.find(option => option.name === townSelect.value);
    setVendorLocationSelect(landmarkSelect, 'Choose landmark', (town?.landmarks || []).map(name => ({ name })), location.landmark);
}

function renderVendorServiceAreaOptions(selectedAreas = []) {
    const container = document.getElementById('merchantServiceAreaOptions');
    container.replaceChildren();
    const selectedRegionId = document.getElementById('merchantLocationRegion')?.value || '';
    const selectedDistrictId = document.getElementById('merchantLocationDistrict')?.value || '';
    getDeliveryLocationHierarchy().forEach(region => {
        if (selectedRegionId && region.id !== selectedRegionId) return;
        region.districts.forEach(district => {
            if (selectedDistrictId && district.id !== selectedDistrictId) return;
            const group = document.createElement('fieldset');
            group.className = 'merchant-service-area-group';
            const legend = document.createElement('legend');
            legend.textContent = `${region.name} · ${district.name}`;
            group.appendChild(legend);
            district.towns.forEach(town => {
                const id = getVendorLocationId(region.name, district.name, town.name);
                const label = document.createElement('label');
                label.className = 'merchant-service-area-option';
                const checkbox = document.createElement('input');
                checkbox.type = 'checkbox';
                checkbox.value = id;
                checkbox.checked = selectedAreas.includes(id);
                const text = document.createElement('span');
                text.textContent = town.name;
                label.append(checkbox, text);
                group.appendChild(label);
            });
            container.appendChild(group);
        });
    });
}

function loadMerchantPickupCoordinates() {
    try {
        const saved = localStorage.getItem('kiryaMerchantPickupCoordinates');
        if (saved === null) return null;
        const coordinates = JSON.parse(saved);
        if (coordinates === null) return null;
        if (!coordinates || !Number.isFinite(coordinates.latitude) || Math.abs(coordinates.latitude) > 90 ||
            !Number.isFinite(coordinates.longitude) || Math.abs(coordinates.longitude) > 180) {
            throw new Error('Saved pickup coordinates are invalid.');
        }
        return coordinates;
    } catch (error) {
        console.error('Unable to load the merchant pickup coordinates.', error);
        showToast('Saved pickup map location could not be loaded.');
        return null;
    }
}

let merchantProfile = loadMerchantProfile();
let merchantPickupAddress = loadMerchantPickupAddress() || merchantProfile.address;
let merchantPickupCoordinates = loadMerchantPickupCoordinates();
function renderMerchantWeeklyHours() {
    const host = document.getElementById('merchantWeeklyHours');
    if (!host) return;
    const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    host.innerHTML = days.map(day => {
        const saved = merchantProfile.weeklyHours?.[day] || {};
        return `<label class="merchant-weekly-hours-row">
          <span>${day}</span>
          <select data-weekly-closed="${day}" aria-label="${day} closed">
            <option value="open" ${saved.closed !== true ? 'selected' : ''}>Open</option>
            <option value="closed" ${saved.closed === true ? 'selected' : ''}>Closed</option>
          </select>
          <input type="time" data-weekly-open="${day}" value="${escapeHtml(saved.open || '09:00')}" ${saved.closed === true ? 'disabled' : ''} aria-label="${day} opening time">
          <input type="time" data-weekly-close="${day}" value="${escapeHtml(saved.close || '21:00')}" ${saved.closed === true ? 'disabled' : ''} aria-label="${day} closing time">
        </label>`;
    }).join('');
    host.querySelectorAll('[data-weekly-closed]').forEach(select => {
        select.addEventListener('change', () => {
            const closed = select.value === 'closed';
            const day = select.dataset.weeklyClosed;
            host.querySelector(`[data-weekly-open="${day}"]`).disabled = closed;
            host.querySelector(`[data-weekly-close="${day}"]`).disabled = closed;
        });
    });
}
document.getElementById('merchantBusinessName').value = merchantProfile.name;
document.getElementById('merchantBusinessCategory').value = merchantProfile.category;
document.getElementById('merchantBusinessPhone').value = merchantProfile.phone;
document.getElementById('merchantPickupAddress').value = merchantPickupAddress;
document.getElementById('merchantStoreDirections').value = merchantProfile.location?.directions || '';
populateVendorLocationFields(merchantProfile.location || {});
renderVendorServiceAreaOptions(merchantProfile.serviceAreas || []);
document.getElementById('merchantPickupAddressStatus').textContent = merchantPickupAddress
    ? merchantPickupCoordinates ? 'Pickup address and map pin are saved for new rider offers.' : 'Pickup location is saved and will be included in new delivery orders.'
    : 'Add the store address before sending rider offers.';

document.getElementById('merchantLocationRegion').addEventListener('change', event => {
    populateVendorLocationFields({ region: event.target.value });
    renderVendorServiceAreaOptions([]);
});
document.getElementById('merchantLocationDistrict').addEventListener('change', event => {
    populateVendorLocationFields({
        region: document.getElementById('merchantLocationRegion').value,
        district: event.target.value
    });
    renderVendorServiceAreaOptions([]);
});
document.getElementById('merchantLocationTown').addEventListener('change', event => {
    populateVendorLocationFields({
        region: document.getElementById('merchantLocationRegion').value,
        district: document.getElementById('merchantLocationDistrict').value,
        town: event.target.value
    });
    renderVendorServiceAreaOptions([]);
});

document.getElementById('merchantPickupAddress').addEventListener('input', () => {
    if (!merchantPickupCoordinates) return;
    merchantPickupCoordinates = null;
    updateMerchantPickupMarkers();
    updateRiderPickupDestination();
    updateRiderPickupRoute(riderLocationMarker?.getLatLng() || null);
});

function setMerchantNavView(view) {
    document.querySelectorAll('[data-merchant-view]').forEach(button => {
        const isActive = button.dataset.merchantView === view;
        button.classList.toggle('active', isActive);
        if (isActive) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
    });
    const isInMore = ['profile', 'reviews'].includes(view);
    merchantMobileMoreToggle?.classList.toggle('active', isInMore);
    if (isInMore) merchantMobileMoreToggle?.setAttribute('aria-current', 'page');
    else merchantMobileMoreToggle?.removeAttribute('aria-current');
}

function setMerchantNavOpen(isOpen) {
    const desktopPersistent = window.innerWidth >= 1024 &&
        document.body.classList.contains('merchant-portal-active');
    const navigationVisible = desktopPersistent || isOpen;
    document.body.classList.toggle('merchant-nav-open', isOpen && !desktopPersistent);
    merchantSidebar?.setAttribute('aria-hidden', String(!navigationVisible));
    if (merchantSidebar) merchantSidebar.inert = !navigationVisible;
    merchantHeaderNavToggles.forEach(toggle => {
        toggle.setAttribute('aria-expanded', String(isOpen));
        toggle.setAttribute('aria-label', isOpen ? 'Close merchant navigation' : 'Open merchant navigation');
    });
}

function toggleMerchantHeaderNavigation() {
    const isOpening = !document.body.classList.contains('merchant-nav-open');
    setMerchantNavOpen(isOpening);
    if (isOpening) merchantSidebarClose?.focus();
}

function closeMerchantNavAndReturnFocus() {
    setMerchantNavOpen(false);
    if (window.innerWidth < 1024) {
        document.querySelector('.generic-screen.active [data-merchant-nav-toggle]')?.focus();
    }
}

function navigateMerchantView(view) {
    document.body.classList.add('merchant-portal-active');
    setMerchantNavView(view);
    rememberLastScreen('merchant', { view });
    const merchantScreens = [
        merchantPortalScreen, merchantProfileScreen, merchantActiveOrdersScreen, merchantOrdersScreen,
        merchantMenuScreen, merchantEditItemScreen, merchantKioskScreen,
        merchantDeliveryScreen, merchantAssignedRidersScreen, merchantCustomersScreen,
        merchantEarningsScreen, merchantReviewsScreen
    ];
    merchantScreens.forEach(screen => screen?.classList.remove('active'));

    if (view === 'dashboard') {
        merchantPortalScreen?.classList.add('active');
        document.getElementById('merchantPortalContent')?.scrollTo({ top: 0 });
    } else if (view === 'profile') {
        merchantProfileScreen?.classList.add('active');
        initMerchantPickupMap();
        setTimeout(() => merchantPickupMap?.invalidateSize(), 100);
    } else if (view === 'kiosk') {
        openMerchantKiosk();
    } else if (view === 'orders') {
        openMerchantOrders();
    } else if (view === 'active-orders') {
        openMerchantActiveOrders();
    } else if (view === 'menu') {
        openMerchantMenu();
    } else if (view === 'delivery') {
        renderMerchantPartners();
        merchantDeliveryScreen?.classList.add('active');
    } else if (view === 'assigned-riders') {
        populateMerchantAssignmentOptions();
        renderMerchantDeliveries();
        merchantAssignedRidersScreen?.classList.add('active');
        initMerchantRiderTrackingMap();
        setTimeout(() => merchantRiderTrackingMap?.invalidateSize(), 100);
        refreshLiveRiderMaps();
    } else if (view === 'customers') {
        renderMerchantCustomers();
        merchantCustomersScreen?.classList.add('active');
    } else if (view === 'earnings') {
        merchantEarningsScreen?.classList.add('active');
        void refreshMerchantEarnings();
    } else if (view === 'reviews') {
        merchantReviewsScreen?.classList.add('active');
    }
    setMerchantNavOpen(false);
    closeMerchantMobileMore();
    if (window.innerWidth < 1024) {
        document.querySelector('.generic-screen.active [data-merchant-nav-toggle]')?.focus();
    }
}

async function refreshMerchantEarnings() {
    const status = document.getElementById('merchantEarningsStatus');
    const total = document.getElementById('merchantCompletedSales');
    const refresh = document.getElementById('merchantEarningsRefresh');
    if (!status || !total) return;
    if (refresh) refresh.disabled = true;
    status.textContent = 'Loading completed orders from Firebase…';
    try {
        const { listMerchantOrders } = await import('./modules/customer-auth.js');
        const orders = await listMerchantOrders();
        const completed = orders.filter(order => order.status === 'delivered');
        const completedValue = completed.reduce((sum, order) =>
            sum + (Number.isSafeInteger(order.total) ? order.total : 0), 0
        );
        total.textContent = formatMerchantCurrency(completedValue);
        status.textContent = `${completed.length} completed order${completed.length === 1 ? '' : 's'} in the latest server records.`;
    } catch (error) {
        console.error('Unable to load merchant completed-order sales.', error);
        total.textContent = 'UGX —';
        status.textContent = error.message || 'Completed-order sales could not be loaded.';
    } finally {
        if (refresh) refresh.disabled = false;
    }
}

function closeMerchantMobileMore() {
    if (merchantMobileMoreSheet) merchantMobileMoreSheet.hidden = true;
    if (merchantMobileMoreBackdrop) merchantMobileMoreBackdrop.hidden = true;
    merchantMobileMoreToggle?.setAttribute('aria-expanded', 'false');
}

function openMerchantMobileMore() {
    if (!merchantMobileMoreSheet || !merchantMobileMoreBackdrop) return;
    merchantMobileMoreSheet.hidden = false;
    merchantMobileMoreBackdrop.hidden = false;
    merchantMobileMoreToggle?.setAttribute('aria-expanded', 'true');
    merchantMobileMoreSheet.querySelector('[data-merchant-view]')?.focus();
}

merchantHeaderNavToggles.forEach(toggle => toggle.addEventListener('click', toggleMerchantHeaderNavigation));
document.querySelectorAll('[data-merchant-back]').forEach(button => button.addEventListener('click', () => {
    if (button.dataset.merchantBack === 'home') {
        [
            merchantPortalScreen, merchantProfileScreen, merchantActiveOrdersScreen, merchantOrdersScreen,
            merchantMenuScreen, merchantEditItemScreen, merchantKioskScreen, merchantDeliveryScreen,
            merchantAssignedRidersScreen, merchantCustomersScreen
        ].forEach(screen => screen?.classList.remove('active'));
        document.body.classList.remove('merchant-portal-active');
        setMerchantNavOpen(false);
        if (getSavedDeliveryLocation()) {
            showDeliveryHome();
            rememberLastScreen('newHome');
        } else {
            showDeliveryLanding();
            rememberLastScreen('home');
        }
        return;
    }
    if (button.dataset.merchantBack === 'menu') {
        navigateMerchantView('menu');
        return;
    }
    navigateMerchantView('dashboard');
}));
merchantSidebarBackdrop?.addEventListener('click', closeMerchantNavAndReturnFocus);
merchantSidebarClose?.addEventListener('click', closeMerchantNavAndReturnFocus);
merchantSidebarNav?.addEventListener('click', event => {
    const button = event.target.closest('[data-merchant-view]');
    if (button) navigateMerchantView(button.dataset.merchantView);
});
merchantMobileBottomNav?.addEventListener('click', event => {
    const button = event.target.closest('[data-merchant-view]');
    if (button) navigateMerchantView(button.dataset.merchantView);
});
merchantMobileMoreSheet?.addEventListener('click', event => {
    const button = event.target.closest('[data-merchant-view]');
    if (button) navigateMerchantView(button.dataset.merchantView);
});
merchantMobileMoreToggle?.addEventListener('click', openMerchantMobileMore);
merchantMobileMoreBackdrop?.addEventListener('click', closeMerchantMobileMore);
document.querySelector('[data-merchant-more-close]')?.addEventListener('click', closeMerchantMobileMore);
document.getElementById('merchantEarningsRefresh')?.addEventListener('click', () => {
    void refreshMerchantEarnings();
});
document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !merchantMobileMoreSheet || merchantMobileMoreSheet.hidden) return;
    closeMerchantMobileMore();
    merchantMobileMoreToggle?.focus();
});
merchantKioskCartJump?.addEventListener('click', () => {
    document.getElementById('merchantKioskCartPanel')?.scrollIntoView({ block: 'start' });
});
function updateMerchantStoreStatus() {
    const action = merchantStoreIsOpen ? 'Close store' : 'Open store';
    const status = merchantStoreIsOpen ? 'Open' : 'Closed';
    const label = merchantStoreToggleBtn?.querySelector('.merchant-side-label');
    if (label) label.textContent = action;
    merchantStoreToggleBtn?.setAttribute('aria-label', action);
    if (merchantStoreToggleBtn) merchantStoreToggleBtn.title = action;
    merchantStoreToggleBtn?.classList.toggle('is-closed', !merchantStoreIsOpen);
    const storeStatusText = document.getElementById('merchantStoreStatusText');
    if (storeStatusText) storeStatusText.textContent = status;
    merchantStoreStatusIndicator?.classList.toggle('is-closed', !merchantStoreIsOpen);
    const closedNotice = document.getElementById('merchantKioskClosedNotice');
    if (closedNotice) closedNotice.hidden = merchantStoreIsOpen;
    const placeOrderButton = document.getElementById('merchantKioskPlaceOrder');
    if (placeOrderButton) placeOrderButton.disabled = !merchantStoreIsOpen || merchantKioskCart.size === 0;
}

merchantStoreToggleBtn?.addEventListener('click', () => {
    merchantStoreIsOpen = !merchantStoreIsOpen;
    try {
        localStorage.setItem('kiryaMerchantStoreOpen', String(merchantStoreIsOpen));
    } catch (error) {
        console.error('Unable to save merchant store status.', error);
        showToast('Store status could not be saved in this browser.');
    }
    updateMerchantStoreStatus();
    const status = merchantStoreIsOpen ? 'open' : 'closed';
    showToast(`Store is now ${status}.`);
});

document.addEventListener('keydown', event => {
    if (!document.body.classList.contains('merchant-nav-open')) return;
    if (event.key === 'Escape') {
        closeMerchantNavAndReturnFocus();
        return;
    }
    if (event.key === 'Tab') {
        const focusableItems = merchantSidebar?.querySelectorAll('button:not([disabled])');
        if (!focusableItems?.length) return;
        const first = focusableItems[0];
        const last = focusableItems[focusableItems.length - 1];
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    }
});

let merchantActiveOrders = loadMerchantCollection('kiryaMerchantActiveOrders', [], order =>
    order && typeof order.id === 'string' && typeof order.customer === 'string' &&
    typeof order.items === 'string' && typeof order.total === 'string' &&
    /\d/.test(order.total) && typeof order.received === 'string' &&
    ['new', 'preparing', 'ready'].includes(order.status)
);

let merchantCustomers = loadMerchantCollection('kiryaMerchantCustomers', [], customer =>
    customer && Number.isInteger(customer.id) && typeof customer.name === 'string' &&
    typeof customer.phone === 'string' && typeof customer.email === 'string' &&
    typeof customer.address === 'string' && Number.isInteger(customer.orders) && customer.orders >= 0
);

let merchantNeedsOrderMigration = false;
merchantActiveOrders = merchantActiveOrders.map(order => {
    const customer = merchantCustomers.find(record =>
        record.id === order.customerId ||
        (order.phone && merchantPhoneKey(record.phone) === merchantPhoneKey(order.phone)) ||
        record.name.toLowerCase() === order.customer.toLowerCase()
    );
    const fulfillment = order.fulfillment || (order.table ? 'dine-in' : 'delivery');
    const deliveryAddress = order.deliveryAddress || (fulfillment === 'delivery' ? customer?.address || '' : '');
    const statusHistory = Array.isArray(order.statusHistory)
        ? order.statusHistory.filter(item => item && typeof item.status === 'string' && Number.isFinite(Date.parse(item.at)))
        : [];
    if (order.fulfillment !== fulfillment || order.deliveryAddress !== deliveryAddress ||
        statusHistory.length !== (order.statusHistory?.length || 0) || !statusHistory.length) {
        merchantNeedsOrderMigration = true;
    }
    return {
        ...order,
        fulfillment,
        deliveryAddress,
        statusHistory: statusHistory.length
            ? statusHistory
            : [{
                status: order.status,
                at: Number.isFinite(Date.parse(order.createdAt)) ? order.createdAt : new Date().toISOString(),
                actor: 'Legacy record'
            }]
    };
});
if (merchantNeedsOrderMigration) saveMerchantCollection('kiryaMerchantActiveOrders', merchantActiveOrders);

let merchantPartners = loadMerchantCollection('kiryaMerchantPartners', [], partner =>
    partner && Number.isInteger(partner.id) && typeof partner.name === 'string' &&
    typeof partner.phone === 'string' && typeof partner.email === 'string' &&
    typeof partner.vehicle === 'string' && typeof partner.area === 'string' &&
    ['active', 'inactive'].includes(partner.status)
).map(partner => ({
    ...partner,
    availability: ['available', 'off-duty'].includes(partner.availability) ? partner.availability : 'off-duty',
    verificationStatus: ['verified', 'pending', 'rejected'].includes(partner.verificationStatus) ? partner.verificationStatus : 'pending',
    adminAudit: Array.isArray(partner.adminAudit) ? partner.adminAudit : []
}));
bindAdminDashboard();

let merchantDeliveries = [];

const merchantDeliveryStatusLabels = {
    offered: 'Offered',
    accepted: 'Accepted',
    assigned: 'Assigned',
    'picked-up': 'Picked up',
    'in-transit': 'In transit',
    delivered: 'Delivered',
    declined: 'Declined',
    failed: 'Failed',
    cancelled: 'Cancelled'
};

let merchantNeedsDeliveryMigration = false;
merchantDeliveries = loadMerchantCollection('kiryaMerchantDeliveries', merchantDeliveries, delivery =>
    delivery && Number.isInteger(delivery.id) && typeof delivery.order === 'string' &&
    typeof delivery.customer === 'string' && typeof delivery.address === 'string' &&
    typeof delivery.driver === 'string' && typeof delivery.phone === 'string' &&
    ['offered', 'accepted', 'assigned', 'picked-up', 'in-transit', 'delivered', 'declined', 'failed', 'cancelled'].includes(delivery.status)
).map(delivery => {
    const now = new Date().toISOString();
    const partner = merchantPartners.find(record => merchantPhoneKey(record.phone) === merchantPhoneKey(delivery.phone));
    const order = merchantActiveOrders.find(record => record.id === delivery.order);
    const customer = order && merchantCustomers.find(record =>
        record.id === order.customerId ||
        (order.phone && merchantPhoneKey(record.phone) === merchantPhoneKey(order.phone)) ||
        record.name.toLowerCase() === order.customer.toLowerCase()
    );
    const assignedAt = delivery.assignedAt || delivery.createdAt || now;
    const statusHistory = Array.isArray(delivery.statusHistory)
        ? delivery.statusHistory.filter(item =>
            item && merchantDeliveryStatusLabels[item.status] && Number.isFinite(Date.parse(item.at))
        )
        : [];
    const status = delivery.status === 'assigned' ? 'accepted' : delivery.status;
    const normalizedHistory = statusHistory.map(item => ({
        ...item,
        status: item.status === 'assigned' ? 'accepted' : item.status,
        actor: item.actor || 'Legacy record'
    }));
    if (!delivery.assignedAt || !delivery.partnerId || status !== delivery.status ||
        !statusHistory.length ||
        normalizedHistory.length !== (delivery.statusHistory?.length || 0) ||
        normalizedHistory.some((item, index) =>
            item.actor !== statusHistory[index]?.actor || item.status !== statusHistory[index]?.status
        ) ||
        (customer && (!delivery.customerId || !delivery.customerPhone))) {
        merchantNeedsDeliveryMigration = true;
    }
    return {
        ...delivery,
        status,
        partnerId: delivery.partnerId || partner?.id || null,
        customerId: delivery.customerId || customer?.id || null,
        customerPhone: delivery.customerPhone || order?.phone || customer?.phone || '',
        address: delivery.address || order?.deliveryAddress || customer?.address || '',
        assignedAt,
        updatedAt: delivery.updatedAt || assignedAt,
        statusHistory: normalizedHistory.length
            ? normalizedHistory
            : [{ status, at: assignedAt, actor: 'Legacy record' }]
    };
});
if (merchantNeedsDeliveryMigration) saveMerchantCollection('kiryaMerchantDeliveries', merchantDeliveries);

const merchantOverdueAfterMs = 30 * 60 * 1000;
const merchantOfferResponseAfterMs = 5 * 60 * 1000;
const merchantRiderWorkloadLimit = 3;
const merchantActiveDeliveryStatuses = ['offered', 'accepted', 'assigned', 'picked-up', 'in-transit'];
const merchantDeliveryTransitions = {
    offered: ['accepted', 'declined', 'cancelled'],
    accepted: ['picked-up', 'failed', 'cancelled'],
    assigned: ['picked-up', 'failed', 'cancelled'],
    'picked-up': ['in-transit', 'failed'],
    'in-transit': ['delivered', 'failed'],
    delivered: [],
    declined: [],
    failed: [],
    cancelled: []
};

document.getElementById('merchantPickupAddressSave').addEventListener('click', async () => {
    const input = document.getElementById('merchantPickupAddress');
    const name = document.getElementById('merchantBusinessName').value.trim();
    const category = document.getElementById('merchantBusinessCategory').value;
    const phone = document.getElementById('merchantBusinessPhone').value.trim();
    const address = input.value.trim();
    const location = {
        region: document.getElementById('merchantLocationRegion').value,
        district: document.getElementById('merchantLocationDistrict').value,
        town: document.getElementById('merchantLocationTown').value,
        landmark: document.getElementById('merchantLocationLandmark').value,
        directions: document.getElementById('merchantStoreDirections').value.trim()
    };
    const selectedServiceAreas = [...document.querySelectorAll('#merchantServiceAreaOptions input:checked')].map(input => input.value);
    if (!name || !category) {
        const field = !name ? document.getElementById('merchantBusinessName') : document.getElementById('merchantBusinessCategory');
        field.focus();
        showToast('Enter the business name and type.');
        return;
    }
    if (phone && phone.replace(/\D/g, '').length < 8) {
        document.getElementById('merchantBusinessPhone').focus();
        showToast('Enter a valid business phone number or leave it blank.');
        return;
    }
    if (!address) {
        input.focus();
        showToast('Enter the business pickup address.');
        return;
    }
    if (!getVendorLocationNode(location)) {
        document.getElementById('merchantLocationRegion').focus();
        showToast('Select the store region, district, town/city and landmark.');
        return;
    }
    if (!selectedServiceAreas.length) {
        document.getElementById('merchantServiceAreaOptions').scrollIntoView({ behavior: 'smooth', block: 'center' });
        showToast('Select at least one town or city where your store delivers.');
        return;
    }
    if (!merchantPickupCoordinates) {
        document.getElementById('merchantPickupAddressStatus').textContent = 'Select your exact store entrance on the map before saving.';
        document.getElementById('merchantPickupMap').scrollIntoView({ behavior: 'smooth', block: 'center' });
        showToast('Select the store pickup pin on the map.');
        return;
    }
    const now = new Date().toISOString();
    const deliveryFee = Number(document.getElementById('merchantDeliveryFee').value);
    const minimumOrder = Number(document.getElementById('merchantMinimumOrder').value);
    const prepTimeMinutes = Number(document.getElementById('merchantPrepTime').value);
    const weeklyHours = {};
    ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].forEach(day => {
        const closed = document.querySelector(`[data-weekly-closed="${day}"]`)?.value === 'closed';
        weeklyHours[day] = {
            closed,
            open: closed ? '' : document.querySelector(`[data-weekly-open="${day}"]`)?.value || '',
            close: closed ? '' : document.querySelector(`[data-weekly-close="${day}"]`)?.value || ''
        };
    });
    if (![deliveryFee, minimumOrder, prepTimeMinutes].every(Number.isSafeInteger) ||
        deliveryFee < 0 || minimumOrder < 0 || prepTimeMinutes < 5 || prepTimeMinutes > 180) {
        showToast('Enter valid delivery, minimum-order and preparation-time values.');
        return;
    }
    const profile = {
        name, category, phone, address, location, serviceAreas: selectedServiceAreas,
        deliveryFee, minimumOrder, prepTimeMinutes, weeklyHours,
        coordinates: merchantPickupCoordinates
    };
    const nextOrders = merchantActiveOrders.map(order => ({
        ...order,
        pickupAddress: order.fulfillment === 'delivery' ? address : order.pickupAddress
    }));
    if (!saveMerchantCollections({
        kiryaMerchantProfile: profile,
        kiryaMerchantPickupAddress: address,
        kiryaMerchantPickupCoordinates: merchantPickupCoordinates,
        kiryaMerchantActiveOrders: nextOrders
    })) return;
    try {
        const auth = await import('./modules/customer-auth.js');
        await auth.saveMerchantBusinessProfile(profile);
    } catch (error) {
        console.error('Unable to save merchant profile to Firebase.', error);
        showToast(error.message || 'The profile was saved locally but could not sync to Firebase.');
        return;
    }
    merchantProfile = profile;
    merchantPickupAddress = address;
    merchantActiveOrders = nextOrders;
    updateMerchantPickupMarkers();
    updateRiderPickupDestination();
    updateRiderPickupRoute(riderLocationMarker?.getLatLng() || null);
    document.getElementById('merchantPickupAddressStatus').textContent =
        `Business profile saved at ${new Date(now).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.${merchantPickupCoordinates ? ' The map pin is included in rider directions.' : ' Select the map to add a rider pickup pin.'}`;
    populateMerchantAssignmentOptions();
    renderMerchantActiveOrders();
    updateMerchantOrderMetrics();
    showToast('Business profile saved.');
});

function merchantPartnerWorkload(partner, excludedDeliveryId = null) {
    return merchantDeliveries.filter(delivery =>
        delivery.id !== excludedDeliveryId &&
        merchantActiveDeliveryStatuses.includes(delivery.status) &&
        (delivery.partnerId === partner.id || merchantPhoneKey(delivery.phone) === merchantPhoneKey(partner.phone))
    ).length;
}

function merchantPartnerCoversAddress(partner, address) {
    const addressTokens = String(address).toLowerCase().split(/[,\s]+/).filter(token => token.length > 2);
    const areaTokens = partner.area.toLowerCase().split(/[,\s]+/).filter(token => token.length > 2);
    return addressTokens.some(token => areaTokens.includes(token));
}

function merchantPartnerIsEligible(partner, address, excludedDeliveryId = null) {
    return partner.status === 'active' && riderIsVerified(partner) &&
        partner.availability === 'available' &&
        merchantPartnerWorkload(partner, excludedDeliveryId) < merchantRiderWorkloadLimit &&
        merchantPartnerCoversAddress(partner, address);
}

function merchantAssignmentPartner(delivery) {
    return merchantPartners.find(partner => partner.id === delivery.partnerId) ||
        merchantPartners.find(partner => merchantPhoneKey(partner.phone) === merchantPhoneKey(delivery.phone));
}

function merchantPartnerCompletedCount(partner) {
    return merchantDeliveries.filter(delivery =>
        delivery.status === 'delivered' &&
        (delivery.partnerId === partner.id || merchantPhoneKey(delivery.phone) === merchantPhoneKey(partner.phone))
    ).length;
}

function merchantPartnerCancelledCount(partner) {
    return merchantDeliveries.filter(delivery =>
        delivery.status === 'cancelled' &&
        (delivery.partnerId === partner.id || merchantPhoneKey(delivery.phone) === merchantPhoneKey(partner.phone))
    ).length;
}

function merchantPartnerCancellationRate(partner) {
    const completed = merchantPartnerCompletedCount(partner);
    const cancelled = merchantPartnerCancelledCount(partner);
    return completed + cancelled ? Math.round(cancelled / (completed + cancelled) * 100) : 0;
}

function merchantDeliveryIsOverdue(delivery) {
    const assignedAt = Date.parse(delivery.assignedAt);
    const offeredDeadline = Date.parse(delivery.offerExpiresAt);
    const timestamp = delivery.status === 'offered'
        ? (Number.isFinite(offeredDeadline) ? offeredDeadline : assignedAt + merchantOfferResponseAfterMs)
        : Date.parse(delivery.statusHistory?.at(-1)?.at || delivery.updatedAt || delivery.assignedAt);
    return merchantActiveDeliveryStatuses.includes(delivery.status) && Number.isFinite(timestamp) &&
        (delivery.status === 'offered' ? Date.now() >= timestamp : Date.now() - timestamp >= merchantOverdueAfterMs);
}

function checkMerchantOverdueDeliveries() {
    if (document.visibilityState !== 'visible') return;
    for (const delivery of merchantDeliveries.filter(merchantDeliveryIsOverdue)) {
        if (notifiedOverdueDeliveries.has(delivery.id)) continue;
        notifiedOverdueDeliveries.add(delivery.id);
        showToast(delivery.status === 'offered'
            ? `Rider response for ${delivery.order} is overdue. Reassign or contact the rider.`
            : `Assignment ${delivery.order} has been active for over 30 minutes.`);
    }
}

function refreshMerchantDeliveryReminders() {
    checkMerchantOverdueDeliveries();
    if (merchantAssignedRidersScreen?.classList.contains('active')) renderMerchantDeliveries();
}

setInterval(refreshMerchantDeliveryReminders, 60_000);
document.addEventListener('visibilitychange', refreshMerchantDeliveryReminders);

function recordMerchantDeliveryStatus(delivery, status, actor = 'Merchant staff') {
    if (status === delivery.status || !merchantDeliveryTransitions[delivery.status]?.includes(status)) return false;
    const reason = ['declined', 'failed', 'cancelled'].includes(status)
        ? prompt(`Enter a reason for marking ${delivery.order} ${merchantDeliveryStatusLabels[status].toLowerCase()}:`)?.trim()
        : '';
    if (['declined', 'failed', 'cancelled'].includes(status) && !reason) {
        renderMerchantDeliveries();
        showToast('A reason is required for this delivery outcome.');
        return false;
    }
    const updatedAt = new Date().toISOString();
    const nextDeliveries = merchantDeliveries.map(record => record.id === delivery.id
        ? {
            ...record,
            status,
            updatedAt,
            statusHistory: [...record.statusHistory, {
                status,
                at: updatedAt,
                actor,
                ...(reason ? { reason } : {})
            }]
        }
        : record
    );
    const order = status === 'delivered'
        ? merchantActiveOrders.find(record => record.id === delivery.order)
        : null;
    const nextActiveOrders = order
        ? merchantActiveOrders.filter(record => record.id !== order.id)
        : merchantActiveOrders;
    const nextPastOrders = order
        ? [{
            ...order,
            status: 'Delivered',
            statusHistory: [
                ...(order.statusHistory || []),
                { status: 'Delivered', at: updatedAt, actor: 'Rider' }
            ],
            date: `Today, ${order.received}`,
            statusColor: '#019E81',
            deliveredAt: updatedAt
        }, ...dummyPastOrders]
        : dummyPastOrders;
    const collections = { kiryaMerchantDeliveries: nextDeliveries };
    if (order) {
        collections.kiryaMerchantActiveOrders = nextActiveOrders;
        collections.kiryaMerchantPastOrders = nextPastOrders;
    }
    if (!saveMerchantCollections(collections)) {
        renderMerchantDeliveries();
        return false;
    }
    merchantDeliveries = nextDeliveries;
    notifiedOverdueDeliveries.delete(delivery.id);
    if (order) {
        merchantActiveOrders = nextActiveOrders;
        dummyPastOrders = nextPastOrders;
    }
    renderMerchantActiveOrders();
    renderMerchantDeliveries();
    renderMerchantPartners();
    renderMerchantAssignmentOptions();
    updateMerchantOrderMetrics();
    renderCustomerOrders();
    showToast(`${delivery.order}: ${merchantDeliveryStatusLabels[status].toLowerCase()}.`);
    return true;
}

function renderMerchantCustomers() {
    const rows = document.getElementById('merchantCustomerRows');
    const search = document.getElementById('merchantCustomerSearch').value.trim().toLowerCase();
    const sort = document.getElementById('merchantCustomerSort').value;
    const filter = document.getElementById('merchantCustomerFilter').value;
    const filtered = merchantCustomers.filter(customer =>
        `${customer.name} ${customer.phone} ${customer.email} ${customer.address}`.toLowerCase().includes(search)
    ).map(customer => {
        const phone = merchantPhoneKey(customer.phone);
        const orders = [...merchantActiveOrders, ...dummyPastOrders].filter(order =>
            order.customerId === customer.id ||
            (order.phone && merchantPhoneKey(order.phone) === phone) ||
            (order.customer && order.customer.toLowerCase() === customer.name.toLowerCase())
        );
        const latest = orders.reduce((date, order) => {
            const timestamp = Date.parse(order.createdAt || order.date || '');
            return Number.isFinite(timestamp) && timestamp > date ? timestamp : date;
        }, Date.parse(customer.lastOrderAt || '') || 0);
        return {
            ...customer,
            matchedOrders: orders,
            lastOrderTimestamp: latest,
            lastOrderLabel: orders[0]?.date || orders[0]?.received || ''
        };
    }).filter(customer => filter === 'frequent'
        ? Math.max(customer.orders, customer.matchedOrders.length) >= 5
        : filter === 'recent'
            ? customer.lastOrderTimestamp && Date.now() - customer.lastOrderTimestamp <= 30 * 24 * 60 * 60 * 1000
            : true
    ).sort((a, b) => sort === 'orders'
        ? Math.max(b.orders, b.matchedOrders.length) - Math.max(a.orders, a.matchedOrders.length)
        : sort === 'recent'
            ? b.lastOrderTimestamp - a.lastOrderTimestamp
            : a.name.localeCompare(b.name));
    document.getElementById('merchantCustomerTableCount').textContent = merchantCustomers.length;
    document.getElementById('merchantCustomerCount').textContent = merchantCustomers.length;
    document.getElementById('merchantCustomerMetric').textContent = merchantCustomers.length;
    const page = paginateMerchantRecords('customers', filtered);
    rows.innerHTML = page.length
        ? page.map(customer => {
            const orderCount = Math.max(customer.orders, customer.matchedOrders.length);
            const lastOrder = customer.lastOrderTimestamp
                ? new Date(customer.lastOrderTimestamp).toLocaleDateString()
                : customer.lastOrderLabel || 'No order recorded';
            const orderHistory = customer.matchedOrders.length
                ? `<details class="merchant-customer-history"><summary>View ${customer.matchedOrders.length} record${customer.matchedOrders.length === 1 ? '' : 's'}</summary><ul>${customer.matchedOrders.map(order => `<li><strong>${escapeMerchantText(order.id)}</strong> - ${escapeMerchantText(order.items)} <span>${escapeMerchantText(order.date || order.received || '')}</span></li>`).join('')}</ul></details>`
                : '<span class="merchant-muted">No matching order records</span>';
            return `
            <tr>
              <td>${escapeMerchantText(customer.name)}</td><td>${escapeMerchantText(customer.phone)}</td>
              <td>${escapeMerchantText(customer.email || '—')}</td><td>${escapeMerchantText(customer.address)}</td>
              <td>${orderCount}</td><td>${escapeMerchantText(lastOrder)}</td><td>${orderHistory}</td>
              <td><div class="merchant-record-actions"><button class="merchant-record-action" type="button" data-customer-action="edit" data-customer-id="${customer.id}">Edit</button><button class="merchant-record-action danger" type="button" data-customer-action="delete" data-customer-id="${customer.id}">Remove</button></div></td>
            </tr>
        `}).join('')
        : '<tr><td class="merchant-record-empty" colspan="8">No customers match your search.</td></tr>';
}

function renderMerchantPartners() {
    const rows = document.getElementById('merchantPartnerRows');
    const search = document.getElementById('merchantPartnerSearch').value.trim().toLowerCase();
    const statusFilter = document.getElementById('merchantPartnerFilter').value;
    const sort = document.getElementById('merchantPartnerSort').value;
    const filtered = merchantPartners.filter(partner =>
        (statusFilter === 'all' ||
            statusFilter === 'active' && partner.status === 'active' ||
            statusFilter === 'inactive' && partner.status === 'inactive' ||
            statusFilter === 'available' && partner.status === 'active' && !merchantPartnerWorkload(partner) && partner.availability === 'available' ||
            statusFilter === 'on-delivery' && merchantPartnerWorkload(partner) > 0 ||
            statusFilter === 'off-duty' && partner.status === 'active' && !merchantPartnerWorkload(partner) && partner.availability === 'off-duty') &&
        `${partner.name} ${partner.phone} ${partner.email} ${partner.vehicle} ${partner.area}`.toLowerCase().includes(search)
    ).sort((a, b) => sort === 'workload'
        ? merchantPartnerWorkload(b) - merchantPartnerWorkload(a)
        : sort === 'completed'
            ? merchantPartnerCompletedCount(b) - merchantPartnerCompletedCount(a)
            : a.name.localeCompare(b.name));
    document.getElementById('merchantPartnerTableCount').textContent = merchantPartners.length;
    const page = paginateMerchantRecords('partners', filtered);
    rows.innerHTML = page.length
        ? page.map(partner => {
            const workload = merchantPartnerWorkload(partner);
            const hasPendingOffer = merchantDeliveries.some(delivery =>
                delivery.partnerId === partner.id && delivery.status === 'offered'
            );
            const availability = isRiderVerificationRequired() && !riderIsVerified(partner)
                ? 'Verification pending'
                : partner.status !== 'active' ? 'Inactive'
                : hasPendingOffer ? 'Offer pending'
                    : workload ? 'On delivery' : partner.availability === 'off-duty' ? 'Off duty' : 'Available';
            return `
            <tr>
              <td>${escapeMerchantText(partner.name)}</td><td>${escapeMerchantText(partner.phone)}</td>
              <td>${escapeMerchantText(partner.email || '—')}</td><td>${escapeMerchantText(partner.vehicle)}</td>
              <td>${escapeMerchantText(partner.area)}</td>
              <td><span class="merchant-status-pill ${riderIsVerified(partner) ? 'delivered' : 'offered'}">${escapeMerchantText(partner.verificationStatus || 'pending')}</span> <span class="merchant-muted">${partner.status === 'active' ? 'Active' : 'Inactive'} · ${escapeMerchantText(availability)}</span><button class="merchant-record-action" type="button" data-partner-action="availability" data-partner-id="${partner.id}" ${partner.status !== 'active' || !riderIsVerified(partner) || workload ? 'disabled' : ''}>${partner.availability === 'off-duty' ? 'Set available' : 'Set off duty'}</button></td>
              <td>${workload} / ${merchantRiderWorkloadLimit} active; ${merchantPartnerCompletedCount(partner)} completed; ${merchantPartnerCancelledCount(partner)} cancelled (${merchantPartnerCancellationRate(partner)}%)</td>
              <td><div class="merchant-record-actions"><button class="merchant-record-action" type="button" data-partner-action="edit" data-partner-id="${partner.id}">Edit</button><button class="merchant-record-action danger" type="button" data-partner-action="delete" data-partner-id="${partner.id}">Remove</button></div></td>
            </tr>
        `}).join('')
        : '<tr><td class="merchant-record-empty" colspan="8">No rides partners match your filters.</td></tr>';
    updateMerchantOrderMetrics();
}

function renderMerchantDeliveries() {
    const rows = document.getElementById('merchantDeliveryRows');
    const search = document.getElementById('merchantDeliverySearch').value.trim().toLowerCase();
    const statusFilter = document.getElementById('merchantDeliveryFilter').value;
    const sort = document.getElementById('merchantDeliverySort').value;
    const filtered = merchantDeliveries.filter(delivery => {
        const partner = merchantAssignmentPartner(delivery);
        return (statusFilter === 'all' || delivery.status === statusFilter) &&
            `${delivery.order} ${delivery.customer} ${delivery.address} ${partner?.name || delivery.driver} ${partner?.phone || delivery.phone}`.toLowerCase().includes(search);
    }).sort((a, b) => sort === 'oldest'
        ? new Date(a.assignedAt) - new Date(b.assignedAt)
        : sort === 'status'
            ? a.status.localeCompare(b.status)
            : sort === 'order'
                ? a.order.localeCompare(b.order, undefined, { numeric: true })
                : new Date(b.assignedAt) - new Date(a.assignedAt));
    const activeCount = merchantDeliveries.filter(delivery => merchantActiveDeliveryStatuses.includes(delivery.status)).length;
    document.getElementById('merchantDeliveryTableCount').textContent = merchantDeliveries.length;
    document.getElementById('merchantAssignedRidersCount').textContent = activeCount;
    const page = paginateMerchantRecords('deliveries', filtered);
    rows.innerHTML = page.length
        ? page.map(delivery => {
            const overdue = merchantDeliveryIsOverdue(delivery);
            const nextStatuses = merchantDeliveryTransitions[delivery.status] || [];
            const assignedDate = new Date(delivery.assignedAt);
            const partner = merchantAssignmentPartner(delivery);
            const isAwaitingResponse = delivery.status === 'offered';
            const statusActions = isAwaitingResponse
                ? `${overdue ? `<button class="merchant-record-action danger" type="button" data-delivery-status="${delivery.id}" data-next-status="declined" data-actor="Merchant staff">No response - reassign</button>` : ''}`
                : nextStatuses.length
                    ? `<select aria-label="Update ${escapeMerchantText(delivery.order)} status" data-delivery-status="${delivery.id}"><option value="">Update status</option>${nextStatuses.map(status => `<option value="${status}">${merchantDeliveryStatusLabels[status]}</option>`).join('')}</select>`
                    : '';
            const timeline = delivery.statusHistory.map(item =>
                `<li><strong>${escapeMerchantText(merchantDeliveryStatusLabels[item.status] || item.status)}</strong> - ${escapeMerchantText(new Date(item.at).toLocaleString())}<span>${escapeMerchantText(item.actor || 'Merchant staff')}</span>${item.reason ? `<p>${escapeMerchantText(item.reason)}</p>` : ''}</li>`
            ).join('');
            return `
            <tr>
              <td>${escapeMerchantText(delivery.order)}</td><td>${escapeMerchantText(delivery.customer)}</td>
              <td>${escapeMerchantText(delivery.address)}</td><td>${escapeMerchantText(partner?.name || delivery.driver)}</td>
              <td>${escapeMerchantText(partner?.phone || delivery.phone)}</td>
              <td><span class="merchant-status-pill ${delivery.status}">${merchantDeliveryStatusLabels[delivery.status]}</span>${isAwaitingResponse && delivery.offerExpiresAt ? `<span class="merchant-muted">Reply by ${escapeMerchantText(new Date(delivery.offerExpiresAt).toLocaleTimeString())}</span>` : ''}${overdue ? `<span class="merchant-overdue-pill">${isAwaitingResponse ? 'Response overdue' : 'Overdue'}</span>` : ''}<details class="merchant-customer-history"><summary>Audit timeline</summary><ul>${timeline}</ul></details></td>
              <td>${Number.isFinite(assignedDate.getTime()) ? escapeMerchantText(assignedDate.toLocaleString()) : '—'}</td>
              <td><div class="merchant-record-actions">${statusActions}${delivery.status === 'offered' ? `<button class="merchant-record-action" type="button" data-delivery-action="edit" data-delivery-id="${delivery.id}">Edit offer</button><button class="merchant-record-action danger" type="button" data-delivery-status="${delivery.id}" data-next-status="cancelled" data-actor="Merchant staff">Cancel offer</button>` : ''}</div></td>
            </tr>
        `}).join('')
        : '<tr><td class="merchant-record-empty" colspan="8">No rider assignments match your filters.</td></tr>';
    checkMerchantOverdueDeliveries();
    updateMerchantOrderMetrics();
    renderMerchantMarketplaceNotifications();
    refreshLiveRiderMaps();
}

function renderMerchantMarketplaceNotifications() {
    const list = document.getElementById('merchantMarketplaceNotifications');
    if (!list) return;
    const marketplaceDeliveries = merchantDeliveries
        .filter(delivery => delivery.marketplace && delivery.status !== 'cancelled' && delivery.status !== 'failed')
        .sort((first, second) => Date.parse(second.assignedAt || '') - Date.parse(first.assignedAt || ''));
    list.innerHTML = marketplaceDeliveries.length ? marketplaceDeliveries.map(delivery => `
      <article class="merchant-marketplace-notice-card">
        <div><strong>${escapeMerchantText(delivery.itemTitle || 'Marketplace delivery')}</strong><span class="merchant-status-pill ${escapeMerchantText(delivery.status)}">${escapeMerchantText(merchantDeliveryStatusLabels[delivery.status] || delivery.status)}</span></div>
                <p><strong>${escapeMerchantText(delivery.driver)}</strong> ${delivery.status === 'delivered' ? 'completed this delivery.' : 'is assigned to collect this item.'} Admin approved ${escapeMerchantText(delivery.assignedAt ? new Date(delivery.assignedAt).toLocaleString() : 'just now')}.</p>
                <p>Vendor notice: recorded in this browser console only; no push message was sent.</p>
        <p>${escapeMerchantText(delivery.itemDescription || '')}</p>
        <dl><div><dt>Pickup</dt><dd>${escapeMerchantText(delivery.pickupAddress || '—')}</dd></div>
          <div><dt>Drop-off area</dt><dd>${escapeMerchantText(delivery.address || '—')}</dd></div>
          <div><dt>Route estimate</dt><dd>~${Number(delivery.pickupToDropoffKm || 0).toFixed(1)} km</dd></div>
                    <div><dt>Rider commission</dt><dd>${formatMerchantCurrency(delivery.commissionAmount || 0)} · ${escapeMerchantText(delivery.commissionStatus || 'locked')}</dd></div>
                    <div><dt>Payout record</dt><dd>${escapeMerchantText(delivery.payoutStatus || 'not eligible')}</dd></div></dl>
                ${(delivery.riderAttestations || []).map(attestation => `<p>Rider ${escapeMerchantText(attestation.step)} confirmation: ${escapeMerchantText(new Date(attestation.recordedAt).toLocaleString())} · rider attestation, not independent proof.</p>`).join('')}
      </article>`).join('') : '<p class="merchant-marketplace-empty">Approved marketplace pickups will appear here.</p>';
}

function resetMerchantCustomerForm() {
    document.getElementById('merchantCustomerForm').reset();
    document.getElementById('merchantCustomerId').value = '';
    document.getElementById('merchantCustomerFormHeading').textContent = 'Register customer';
    document.getElementById('merchantCustomerForm').querySelector('[type="submit"]').textContent = 'Save customer';
    document.getElementById('merchantCustomerCancelEdit').hidden = true;
}

function resetMerchantDeliveryForm() {
    document.getElementById('merchantDeliveryForm').reset();
    document.getElementById('merchantDeliveryId').value = '';
    document.getElementById('merchantDeliveryFormHeading').textContent = 'Dispatch ready delivery';
    document.getElementById('merchantDeliveryForm').querySelector('[type="submit"]').textContent = 'Send rider offer';
    document.getElementById('merchantDeliveryCancelEdit').hidden = true;
    document.getElementById('merchantRiderWorkloadWarning').hidden = true;
    populateMerchantAssignmentOptions();
}

function merchantOrderCustomer(order) {
    return merchantCustomers.find(record =>
        record.id === order.customerId ||
        (order.phone && merchantPhoneKey(record.phone) === merchantPhoneKey(order.phone)) ||
        record.name.toLowerCase() === order.customer.toLowerCase()
    );
}

function merchantOrderDeliveryAddress(order) {
    return order.deliveryAddress || merchantOrderCustomer(order)?.address || '';
}

function merchantOrderCustomerPhone(order) {
    return order.phone || merchantOrderCustomer(order)?.phone || '';
}

function merchantOrderCanDispatch(order) {
    return order.fulfillment === 'delivery' &&
        order.status === 'ready' &&
        Boolean(merchantOrderDeliveryAddress(order)) &&
        Boolean(order.pickupAddress || merchantPickupAddress) &&
        merchantPhoneKey(merchantOrderCustomerPhone(order)).length >= 8;
}

function populateMerchantAssignmentOptions() {
    const orderSelect = document.getElementById('merchantDeliveryOrder');
    const partnerSelect = document.getElementById('merchantDeliveryPartner');
    if (!orderSelect || !partnerSelect) return;
    const selectedOrder = orderSelect.value;
    const selectedPartner = partnerSelect.value;
    const editingDelivery = merchantDeliveries.find(record =>
        record.id === Number(document.getElementById('merchantDeliveryId').value)
    );
    const availableOrders = merchantActiveOrders.filter(order =>
        merchantOrderCanDispatch(order) &&
        !merchantDeliveries.some(delivery =>
            merchantActiveDeliveryStatuses.includes(delivery.status) &&
            delivery.order === order.id && delivery.id !== editingDelivery?.id
        )
    );
    const currentOrder = editingDelivery && !availableOrders.some(order => order.id === editingDelivery.order)
        ? merchantActiveOrders.find(order => order.id === editingDelivery.order) || {
            id: editingDelivery.order,
            customer: editingDelivery.customer
        }
        : null;
    orderSelect.innerHTML = '<option value="">Choose an active order</option>' +
        (currentOrder
            ? `<option value="${escapeMerchantText(currentOrder.id)}">${escapeMerchantText(currentOrder.id)} - ${escapeMerchantText(currentOrder.customer)} (current assignment)</option>`
            : '') +
        availableOrders.map(order =>
            `<option value="${escapeMerchantText(order.id)}">${escapeMerchantText(order.id)} - ${escapeMerchantText(order.customer)}</option>`
        ).join('');
    if ([...orderSelect.options].some(option => option.value === selectedOrder)) orderSelect.value = selectedOrder;
    if ([...partnerSelect.options].some(option => option.value === selectedPartner)) partnerSelect.value = selectedPartner;
    updateMerchantAssignmentOrder();
}

function updateMerchantAssignmentOrder() {
    const order = merchantActiveOrders.find(record =>
        record.id === document.getElementById('merchantDeliveryOrder').value
    );
    const editingDelivery = merchantDeliveries.find(record =>
        record.id === Number(document.getElementById('merchantDeliveryId').value)
    );
    document.getElementById('merchantDeliveryCustomer').value = order?.customer || editingDelivery?.customer || '';
    document.getElementById('merchantDeliveryCustomerPhone').value =
        (order && merchantOrderCustomerPhone(order)) || editingDelivery?.customerPhone || '';
    document.getElementById('merchantDeliveryAddress').value =
        (order && merchantOrderDeliveryAddress(order)) || editingDelivery?.address || '';
    const eligibility = document.getElementById('merchantDispatchEligibility');
    const complete = order && merchantOrderCanDispatch(order);
    eligibility.textContent = !order
        ? 'Choose a ready delivery order. Customer contact details and address will be copied from that order.'
        : complete
            ? `Ready to dispatch ${order.id}. Customer details come from the order; rider pickup details come from the store location.`
            : `${order.id} needs a customer phone, delivery address, and saved store pickup location before dispatch.`;
    eligibility.classList.toggle('is-warning', Boolean(order) && !complete);
    populateMerchantAssignmentPartners();
    const locations = readLiveRiderLocations();
    if (locations) updateMerchantRiderTrackingMap(locations);
}

function populateMerchantAssignmentPartners() {
    const orderSelect = document.getElementById('merchantDeliveryOrder');
    const partnerSelect = document.getElementById('merchantDeliveryPartner');
    if (!orderSelect || !partnerSelect) return;
    const selectedPartner = partnerSelect.value;
    const editingDelivery = merchantDeliveries.find(record =>
        record.id === Number(document.getElementById('merchantDeliveryId').value)
    );
    const address = document.getElementById('merchantDeliveryAddress').value.trim();
    const currentPartnerId = editingDelivery?.partnerId;
    partnerSelect.innerHTML = '<option value="">Choose an eligible rider</option>' +
        merchantPartners.filter(partner =>
            merchantPartnerIsEligible(partner, address, editingDelivery?.id) || partner.id === currentPartnerId
        ).map(partner => {
            const workload = merchantPartnerWorkload(partner, editingDelivery?.id);
            return `<option value="${partner.id}">${escapeMerchantText(partner.name)} - ${escapeMerchantText(partner.phone)} (${partner.area}; ${workload}/${merchantRiderWorkloadLimit} active)</option>`;
        }).join('');
    if ([...partnerSelect.options].some(option => option.value === selectedPartner)) partnerSelect.value = selectedPartner;
    const selectedRider = merchantPartners.find(partner => partner.id === Number(partnerSelect.value));
    document.getElementById('merchantDeliveryPhone').value = selectedRider?.phone || '';
    updateMerchantRiderWorkloadWarning();
}

function updateMerchantRiderWorkloadWarning() {
    const partner = merchantPartners.find(record =>
        record.id === Number(document.getElementById('merchantDeliveryPartner').value)
    );
    const warning = document.getElementById('merchantRiderWorkloadWarning');
    if (!partner) {
        const address = document.getElementById('merchantDeliveryAddress').value.trim();
        warning.textContent = address
            ? 'No active, available rider currently covers this address and has capacity.'
            : 'Select an eligible delivery order before choosing a rider.';
        warning.classList.add('is-warning');
        warning.hidden = false;
        return;
    }
    const editingDeliveryId = Number(document.getElementById('merchantDeliveryId').value) || null;
    const workload = merchantPartnerWorkload(partner, editingDeliveryId);
    const address = document.getElementById('merchantDeliveryAddress').value.trim();
    const eligible = merchantPartnerIsEligible(partner, address, editingDeliveryId);
    warning.textContent = !merchantPartnerCoversAddress(partner, address)
        ? `${partner.name} does not cover this delivery address.`
        : workload >= merchantRiderWorkloadLimit
            ? `${partner.name} has reached the active assignment limit.`
            : !eligible
                ? `${partner.name} is not available for a new assignment.`
                : `${partner.name} is eligible for this delivery (${workload}/${merchantRiderWorkloadLimit} active).`;
    warning.classList.toggle('is-warning', !eligible);
    warning.hidden = false;
}

document.getElementById('merchantCustomerForm').addEventListener('submit', event => {
    event.preventDefault();
    const phone = document.getElementById('merchantCustomerPhone').value.trim();
    if (phone.replace(/\D/g, '').length < 8) {
        document.getElementById('merchantCustomerPhone').focus();
        showToast('Enter a valid customer phone number.');
        return;
    }
    const customerId = Number(document.getElementById('merchantCustomerId').value);
    const duplicate = merchantCustomers.find(record =>
        merchantPhoneKey(record.phone) === merchantPhoneKey(phone) && record.id !== customerId
    );
    if (duplicate && customerId) {
        showToast(`That phone number belongs to ${duplicate.name}. Edit that customer record instead.`);
        return;
    }
    if (duplicate && !confirm(`${duplicate.name} already has this phone number. Update that customer record instead?`)) return;
    const matchingCustomerId = duplicate?.id || customerId;
    const existingCustomer = merchantCustomers.find(record => record.id === matchingCustomerId);
    const updatedAt = new Date().toISOString();
    const customer = {
        id: matchingCustomerId || Math.max(0, ...merchantCustomers.map(record => record.id)) + 1,
        name: document.getElementById('merchantCustomerName').value.trim(),
        phone,
        email: document.getElementById('merchantCustomerEmail').value.trim(),
        address: document.getElementById('merchantCustomerAddress').value.trim(),
        orders: existingCustomer?.orders || 0,
        lastOrderAt: existingCustomer?.lastOrderAt || null,
        createdAt: existingCustomer?.createdAt || updatedAt,
        updatedAt
    };
    const nextCustomers = existingCustomer
        ? merchantCustomers.map(record => record.id === customer.id ? customer : record)
        : [customer, ...merchantCustomers];
    if (!saveMerchantCollection('kiryaMerchantCustomers', nextCustomers)) return;
    merchantCustomers = nextCustomers;
    resetMerchantCustomerForm();
    renderMerchantCustomers();
    renderMerchantAssignmentOptions();
    showToast(duplicate ? 'Existing customer record updated.' : 'Customer saved.');
});

document.getElementById('merchantCustomerRows').addEventListener('click', event => {
    const button = event.target.closest('[data-customer-action]');
    if (!button) return;
    const customer = merchantCustomers.find(record => record.id === Number(button.dataset.customerId));
    if (!customer) return;
    if (button.dataset.customerAction === 'edit') {
        document.getElementById('merchantCustomerId').value = customer.id;
        document.getElementById('merchantCustomerName').value = customer.name;
        document.getElementById('merchantCustomerPhone').value = customer.phone;
        document.getElementById('merchantCustomerEmail').value = customer.email;
        document.getElementById('merchantCustomerAddress').value = customer.address;
        document.getElementById('merchantCustomerFormHeading').textContent = 'Edit customer';
        document.getElementById('merchantCustomerForm').querySelector('[type="submit"]').textContent = 'Update customer';
        document.getElementById('merchantCustomerCancelEdit').hidden = false;
        document.getElementById('merchantCustomerName').focus();
    } else {
        const hasActiveAssignment = merchantDeliveries.some(delivery =>
            merchantActiveDeliveryStatuses.includes(delivery.status) &&
            (delivery.customerId === customer.id || delivery.customer.toLowerCase() === customer.name.toLowerCase())
        );
        if (hasActiveAssignment) {
            showToast('This customer has an active rider assignment. Complete or reassign it before removal.');
            return;
        }
        if (!confirm(`Remove ${customer.name} from the customer directory?`)) return;
        const nextCustomers = merchantCustomers.filter(record => record.id !== customer.id);
        if (!saveMerchantCollection('kiryaMerchantCustomers', nextCustomers)) return;
        merchantCustomers = nextCustomers;
        renderMerchantCustomers();
        renderMerchantAssignmentOptions();
        showToast('Customer removed.');
    }
});

document.getElementById('merchantCustomerCancelEdit').addEventListener('click', resetMerchantCustomerForm);

document.getElementById('merchantDeliveryForm').addEventListener('submit', event => {
    event.preventDefault();
    const partner = merchantPartners.find(record =>
        record.id === Number(document.getElementById('merchantDeliveryPartner').value)
    );
    const deliveryId = document.getElementById('merchantDeliveryId').value;
    const existingDelivery = merchantDeliveries.find(record => record.id === Number(deliveryId));
    const orderNumber = document.getElementById('merchantDeliveryOrder').value.trim();
    const order = merchantActiveOrders.find(record => record.id === orderNumber);
    if (!order || !merchantOrderCanDispatch(order)) {
        document.getElementById('merchantDeliveryOrder').focus();
        showToast('Choose an eligible ready delivery order with customer contact details and a delivery address.');
        return;
    }
    if (merchantDeliveries.some(record =>
        record.order.toLowerCase() === orderNumber.toLowerCase() &&
        record.id !== existingDelivery?.id &&
        merchantActiveDeliveryStatuses.includes(record.status)
    )) {
        document.getElementById('merchantDeliveryOrder').focus();
        showToast('This order already has an active rider offer or assignment.');
        return;
    }
    const customer = merchantOrderCustomer(order);
    const address = merchantOrderDeliveryAddress(order);
    const customerPhone = merchantOrderCustomerPhone(order);
    if (!partner || !merchantPartnerIsEligible(partner, address, existingDelivery?.id)) {
        document.getElementById('merchantDeliveryPartner').focus();
        showToast('Select an active, available rider within the service area and below the workload limit.');
        return;
    }
    const now = new Date().toISOString();
    const status = 'offered';
    const history = existingDelivery?.statusHistory || [];
    const statusHistory = [
        ...history,
        { status, at: now, actor: 'Merchant staff', ...(existingDelivery ? { reason: 'Rider offer updated' } : {}) }
    ];
    const delivery = {
        id: deliveryId ? Number(deliveryId) : Math.max(0, ...merchantDeliveries.map(record => record.id)) + 1,
        order: orderNumber,
        customer: order.customer,
        customerId: customer?.id || order.customerId || null,
        customerPhone,
        address,
        deliveryNavigationLink: order.deliveryNavigationLink || '',
        pickupAddress: order.pickupAddress || merchantPickupAddress,
        partnerId: partner.id,
        driver: partner.name,
        phone: partner.phone,
        status,
        createdAt: existingDelivery?.createdAt || now,
        assignedAt: now,
        offerExpiresAt: new Date(Date.now() + merchantOfferResponseAfterMs).toISOString(),
        updatedAt: now,
        statusHistory
    };
    const nextDeliveries = existingDelivery
        ? merchantDeliveries.map(record => record.id === delivery.id ? delivery : record)
        : [delivery, ...merchantDeliveries];
    if (!saveMerchantCollection('kiryaMerchantDeliveries', nextDeliveries)) return;
    merchantDeliveries = nextDeliveries;
    notifiedOverdueDeliveries.delete(delivery.id);
    resetMerchantDeliveryForm();
    renderMerchantDeliveries();
    renderMerchantPartners();
    renderMerchantActiveOrders();
    updateMerchantOrderMetrics();
    showToast(existingDelivery ? 'Rider offer updated.' : 'Delivery offer sent to rider.');
});

document.getElementById('merchantDeliveryRows').addEventListener('click', event => {
    const statusButton = event.target.closest('[data-next-status]');
    if (statusButton) {
        const delivery = merchantDeliveries.find(record => record.id === Number(statusButton.dataset.deliveryStatus));
        if (delivery) recordMerchantDeliveryStatus(delivery, statusButton.dataset.nextStatus, statusButton.dataset.actor);
        return;
    }
    const button = event.target.closest('[data-delivery-action]');
    if (!button) return;
    const delivery = merchantDeliveries.find(record => record.id === Number(button.dataset.deliveryId));
    if (!delivery) return;
    if (button.dataset.deliveryAction === 'edit' && delivery.status === 'offered') {
        document.getElementById('merchantDeliveryId').value = delivery.id;
        populateMerchantAssignmentOptions();
        document.getElementById('merchantDeliveryOrder').value = delivery.order;
        updateMerchantAssignmentOrder();
        document.getElementById('merchantDeliveryAddress').value = delivery.address;
        document.getElementById('merchantDeliveryCustomerPhone').value = delivery.customerPhone || '';
        document.getElementById('merchantDeliveryPartner').value = String(delivery.partnerId || '');
        document.getElementById('merchantDeliveryPhone').value = delivery.phone;
        populateMerchantAssignmentPartners();
        document.getElementById('merchantDeliveryFormHeading').textContent = 'Update rider offer';
        document.getElementById('merchantDeliveryForm').querySelector('[type="submit"]').textContent = 'Update offer';
        document.getElementById('merchantDeliveryCancelEdit').hidden = false;
        updateMerchantRiderWorkloadWarning();
        document.getElementById('merchantDeliveryOrder').focus();
    }
});

document.getElementById('merchantDeliveryRows').addEventListener('change', event => {
    const select = event.target.closest('select[data-delivery-status]');
    if (!select || !select.value) return;
    const delivery = merchantDeliveries.find(record => record.id === Number(select.dataset.deliveryStatus));
    if (delivery) recordMerchantDeliveryStatus(delivery, select.value);
});

document.getElementById('merchantDeliveryCancelEdit').addEventListener('click', resetMerchantDeliveryForm);
document.getElementById('merchantDeliveryOrder').addEventListener('change', updateMerchantAssignmentOrder);
document.getElementById('merchantDeliveryPartner').addEventListener('change', event => {
    const partner = merchantPartners.find(record => record.id === Number(event.target.value));
    document.getElementById('merchantDeliveryPhone').value = partner?.phone || '';
    updateMerchantRiderWorkloadWarning();
});

function resetMerchantPartnerForm() {
    document.getElementById('merchantPartnerForm').reset();
    document.getElementById('merchantPartnerId').value = '';
    document.getElementById('merchantPartnerFormHeading').textContent = 'Register rides partner';
    document.getElementById('merchantPartnerForm').querySelector('[type="submit"]').textContent = 'Save partner';
    document.getElementById('merchantPartnerCancelEdit').hidden = true;
}

document.getElementById('merchantPartnerForm').addEventListener('submit', event => {
    event.preventDefault();
    const phone = document.getElementById('merchantPartnerPhone').value.trim();
    if (phone.replace(/\D/g, '').length < 8) {
        document.getElementById('merchantPartnerPhone').focus();
        showToast('Enter a valid rides partner phone number.');
        return;
    }
    const partnerId = document.getElementById('merchantPartnerId').value;
    const existingPartner = merchantPartners.find(record => record.id === Number(partnerId));
    const hasActiveAssignments = existingPartner && merchantPartnerWorkload(existingPartner) > 0;
    if (hasActiveAssignments && merchantPhoneKey(existingPartner.phone) !== merchantPhoneKey(phone)) {
        document.getElementById('merchantPartnerPhone').focus();
        showToast('Complete this rider’s active assignments before changing their phone number.');
        return;
    }
    if (hasActiveAssignments && document.getElementById('merchantPartnerStatus').value !== 'active') {
        showToast('Complete this rider’s active assignments before deactivating them.');
        return;
    }
    if (hasActiveAssignments && document.getElementById('merchantPartnerAvailability').value === 'off-duty') {
        showToast('A rider with active assignments cannot be marked off duty.');
        return;
    }
    const partner = {
        id: partnerId ? Number(partnerId) : Math.max(0, ...merchantPartners.map(record => record.id)) + 1,
        name: document.getElementById('merchantPartnerName').value.trim(),
        phone,
        email: document.getElementById('merchantPartnerEmail').value.trim(),
        vehicle: document.getElementById('merchantPartnerVehicle').value.trim(),
        area: document.getElementById('merchantPartnerArea').value.trim(),
        status: document.getElementById('merchantPartnerStatus').value,
        availability: existingPartner ? document.getElementById('merchantPartnerAvailability').value : 'off-duty',
        verificationStatus: existingPartner?.verificationStatus || 'pending',
        adminAudit: existingPartner?.adminAudit || [],
        createdAt: existingPartner?.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString()
    };
    const nextPartners = existingPartner
        ? merchantPartners.map(record => record.id === partner.id ? partner : record)
        : [partner, ...merchantPartners];
    if (!saveMerchantCollection('kiryaMerchantPartners', nextPartners)) return;
    merchantPartners = nextPartners;
    resetMerchantPartnerForm();
    renderMerchantPartners();
    renderMerchantAssignmentOptions();
    showToast('Rides partner saved.');
});

document.getElementById('merchantPartnerRows').addEventListener('click', event => {
    const button = event.target.closest('[data-partner-action]');
    if (!button) return;
    const partner = merchantPartners.find(record => record.id === Number(button.dataset.partnerId));
    if (!partner) return;
    if (button.dataset.partnerAction === 'edit') {
        document.getElementById('merchantPartnerId').value = partner.id;
        document.getElementById('merchantPartnerName').value = partner.name;
        document.getElementById('merchantPartnerPhone').value = partner.phone;
        document.getElementById('merchantPartnerEmail').value = partner.email;
        document.getElementById('merchantPartnerVehicle').value = partner.vehicle;
        document.getElementById('merchantPartnerArea').value = partner.area;
        document.getElementById('merchantPartnerStatus').value = partner.status;
        document.getElementById('merchantPartnerAvailability').value = partner.availability;
        document.getElementById('merchantPartnerFormHeading').textContent = 'Edit rides partner';
        document.getElementById('merchantPartnerForm').querySelector('[type="submit"]').textContent = 'Update partner';
        document.getElementById('merchantPartnerCancelEdit').hidden = false;
        document.getElementById('merchantPartnerName').focus();
    } else if (button.dataset.partnerAction === 'availability') {
        if (merchantPartnerWorkload(partner)) {
            showToast('A rider with active assignments cannot be taken off duty.');
            return;
        }
        const nextPartners = merchantPartners.map(record => record.id === partner.id
            ? { ...record, availability: record.availability === 'off-duty' ? 'available' : 'off-duty', updatedAt: new Date().toISOString() }
            : record
        );
        if (!saveMerchantCollection('kiryaMerchantPartners', nextPartners)) return;
        merchantPartners = nextPartners;
        renderMerchantPartners();
        renderMerchantAssignmentOptions();
        showToast(`${partner.name} is now ${partner.availability === 'off-duty' ? 'available' : 'off duty'}.`);
    } else if (merchantPartnerWorkload(partner)) {
        showToast('A rides partner with active assignments cannot be removed.');
    } else if (confirm(`Remove ${partner.name} from rides partners?`)) {
        const nextPartners = merchantPartners.filter(record => record.id !== partner.id);
        if (!saveMerchantCollection('kiryaMerchantPartners', nextPartners)) return;
        merchantPartners = nextPartners;
        renderMerchantPartners();
        renderMerchantAssignmentOptions();
        showToast('Rides partner removed.');
    }
});

document.getElementById('merchantPartnerCancelEdit').addEventListener('click', resetMerchantPartnerForm);

const merchantRegisterRenderers = {
    customers: renderMerchantCustomers,
    partners: renderMerchantPartners,
    deliveries: renderMerchantDeliveries
};

for (const [type, render] of Object.entries(merchantRegisterRenderers)) {
    const section = type === 'partners' ? 'Partner' : type === 'customers' ? 'Customer' : 'Delivery';
    document.getElementById(`merchant${section}Prev`).addEventListener('click', () => {
        merchantRecordPages[type] = Math.max(1, merchantRecordPages[type] - 1);
        render();
    });
    document.getElementById(`merchant${section}Next`).addEventListener('click', () => {
        merchantRecordPages[type] += 1;
        render();
    });
    const searchId = type === 'customers' ? 'merchantCustomerSearch'
        : type === 'partners' ? 'merchantPartnerSearch' : 'merchantDeliverySearch';
    const filterId = type === 'partners' ? 'merchantPartnerFilter'
        : type === 'deliveries' ? 'merchantDeliveryFilter'
            : 'merchantCustomerFilter';
    [searchId, filterId, `merchant${section}Sort`].filter(Boolean).forEach(id => {
        document.getElementById(id).addEventListener(id === searchId ? 'input' : 'change', () => {
            merchantRecordPages[type] = 1;
            render();
        });
    });
}

document.getElementById('merchantCustomerExport').addEventListener('click', () => exportMerchantRecords(
    'customers.csv',
    merchantCustomers.map(customer => {
        const matchingOrders = [...merchantActiveOrders, ...dummyPastOrders].filter(order =>
        order.customerId === customer.id ||
        (order.phone && merchantPhoneKey(order.phone) === merchantPhoneKey(customer.phone)) ||
        (order.customer && order.customer.toLowerCase() === customer.name.toLowerCase())
        );
        const latestOrder = matchingOrders.reduce((latest, order) => {
        const timestamp = Date.parse(order.createdAt || order.date || '');
        return Number.isFinite(timestamp) && timestamp > latest ? timestamp : latest;
        }, Date.parse(customer.lastOrderAt || '') || 0);
        return {
        ...customer,
        orders: Math.max(customer.orders, matchingOrders.length),
        lastOrder: latestOrder ? new Date(latestOrder).toLocaleDateString() : ''
        };
    }),
    [['id', 'ID'], ['name', 'Name'], ['phone', 'Phone'], ['email', 'Email'], ['address', 'Address'], ['orders', 'Orders'], ['lastOrder', 'Last order'], ['createdAt', 'Created at'], ['updatedAt', 'Updated at']]
));
document.getElementById('merchantPartnerExport').addEventListener('click', () => exportMerchantRecords(
    'rides-partners.csv',
    merchantPartners.map(partner => ({
        ...partner,
        availability: merchantDeliveries.some(delivery =>
            delivery.partnerId === partner.id && delivery.status === 'offered'
        ) ? 'Offer pending' : merchantPartnerWorkload(partner) ? 'On delivery' : partner.availability,
        activeAssignments: merchantPartnerWorkload(partner),
        completedDeliveries: merchantPartnerCompletedCount(partner),
        cancelledDeliveries: merchantPartnerCancelledCount(partner),
        cancellationRate: `${merchantPartnerCancellationRate(partner)}%`
    })),
    [['id', 'ID'], ['name', 'Name'], ['phone', 'Phone'], ['email', 'Email'], ['vehicle', 'Vehicle'], ['area', 'Service area'], ['status', 'Account status'], ['availability', 'Availability'], ['activeAssignments', 'Active assignments'], ['completedDeliveries', 'Completed deliveries'], ['cancelledDeliveries', 'Cancelled deliveries'], ['cancellationRate', 'Cancellation rate'], ['createdAt', 'Created at'], ['updatedAt', 'Updated at']]
));
document.getElementById('merchantDeliveryExport').addEventListener('click', () => exportMerchantRecords(
    'rider-assignments.csv',
    merchantDeliveries,
    [['id', 'ID'], ['order', 'Order'], ['customer', 'Customer'], ['customerPhone', 'Customer phone'], ['address', 'Address'], ['driver', 'Rider'], ['phone', 'Rider phone'], ['status', 'Status'], ['createdAt', 'Created at'], ['assignedAt', 'Offer sent at'], ['offerExpiresAt', 'Offer response deadline'], ['updatedAt', 'Last updated'], ['statusHistory', 'Audit history']]
));

const merchantKioskCart = new Map();
updateMerchantStoreStatus();
let merchantKioskCategory = 'All';
let merchantKioskSearchTerm = '';
function openMerchantKiosk() {
    setMerchantNavView('kiosk');
    renderMerchantKioskCatalog();
    merchantKioskScreen?.classList.add('active');
}

function renderMerchantKioskCatalog() {
    const closedNotice = document.getElementById('merchantKioskClosedNotice');
    if (closedNotice) closedNotice.hidden = merchantStoreIsOpen;
    updateMerchantKioskFulfillment();
    renderMerchantKioskSavedCustomers();
    renderMerchantKioskCategories();
    renderMerchantKioskProducts();
    renderMerchantKioskCart();
}

function updateMerchantKioskFulfillment() {
    const isDelivery = document.getElementById('merchantKioskFulfillment').value === 'delivery';
    const addressField = document.getElementById('merchantKioskDeliveryAddressField');
    const addressInput = document.getElementById('merchantKioskDeliveryAddress');
    const tableField = document.getElementById('merchantKioskTableField');
    const tableInput = document.getElementById('merchantKioskTableNumber');
    addressField.hidden = !isDelivery;
    addressInput.required = isDelivery;
    tableField.hidden = isDelivery;
    tableInput.required = !isDelivery;
}

function renderMerchantKioskSavedCustomers() {
    const select = document.getElementById('merchantKioskSavedCustomer');
    if (!select) return;
    const selected = select.value;
    select.innerHTML = '<option value="">New customer</option>' +
        merchantCustomers.map(customer => `<option value="${customer.id}">${escapeMerchantText(customer.name)} - ${escapeMerchantText(customer.phone)}</option>`).join('');
    if (merchantCustomers.some(customer => String(customer.id) === selected)) select.value = selected;
}

document.getElementById('merchantKioskSavedCustomer')?.addEventListener('change', event => {
    const customer = merchantCustomers.find(record => record.id === Number(event.target.value));
    document.getElementById('merchantKioskCustomerName').value = customer?.name || '';
    document.getElementById('merchantKioskCustomerPhone').value = customer?.phone || '';
    document.getElementById('merchantKioskDeliveryAddress').value = customer?.address || '';
});

document.getElementById('merchantKioskFulfillment')?.addEventListener('change', updateMerchantKioskFulfillment);

function renderMerchantKioskCategories() {
    const categories = document.getElementById('merchantKioskCategories');
    if (!categories) return;

    const availableCategories = [...new Set(merchantMenuItems.filter(item => item.active).map(item => item.category || 'Other'))];
    if (!availableCategories.includes(merchantKioskCategory) && merchantKioskCategory !== 'All') merchantKioskCategory = 'All';
    const categoryOptions = ['All', ...availableCategories];
    categories.innerHTML = categoryOptions.map(category => `
        <button class="merchant-kiosk-category ${category === merchantKioskCategory ? 'active' : ''}" type="button" data-kiosk-category="${escapeMerchantText(category)}" aria-pressed="${category === merchantKioskCategory}">
            ${escapeMerchantText(category)}
        </button>
    `).join('');
}

function renderMerchantKioskProducts() {
    const products = document.getElementById('merchantKioskProducts');
    if (!products) return;

    const availableItems = merchantMenuItems.filter(item => item.active);
    const shownItems = availableItems.filter(item => {
        const matchesCategory = merchantKioskCategory === 'All' || (item.category || 'Other') === merchantKioskCategory;
        const searchableText = `${item.name} ${item.description || ''} ${item.ingredients || ''}`.toLowerCase();
        return matchesCategory && searchableText.includes(merchantKioskSearchTerm);
    });
    document.getElementById('merchantKioskAvailableCount').textContent = `${availableItems.length} items available`;

    if (shownItems.length === 0) {
        products.innerHTML = '<div class="merchant-kiosk-empty">No menu items match your search.</div>';
        return;
    }

    products.innerHTML = shownItems.map(item => {
        const cartEntry = merchantKioskCart.get(item.id);
        const photoSource = getProductPhotoSource(item.image);
        const photo = photoSource
            ? `<img src="${escapeMerchantText(photoSource)}" alt="${escapeMerchantText(item.name)}" loading="lazy">`
            : `<div class="merchant-kiosk-product-placeholder" aria-hidden="true">${escapeMerchantText(item.img || '🍽')}</div>`;
        return `
            <article class="merchant-kiosk-product-card">
                <div class="merchant-kiosk-product-image">${photo}</div>
                <div class="merchant-kiosk-product-content">
                    <div class="merchant-kiosk-product-title-row"><h3>${escapeMerchantText(item.name)}</h3><strong>${formatMerchantCurrency(item.price)}</strong></div>
                    <div class="merchant-kiosk-product-meta">
                        <span class="merchant-kiosk-product-category">${escapeMerchantText(item.category || 'Other')}</span>
                        <span class="merchant-kiosk-ingredients">${escapeMerchantText(item.ingredients || 'Ask our team for details.')}</span>
                    </div>
                    <button class="merchant-kiosk-add ${cartEntry ? 'is-added' : ''}" type="button" data-kiosk-add="${item.id}" ${merchantStoreIsOpen ? '' : 'disabled'}><span aria-hidden="true">＋</span> ${cartEntry ? `Added (${cartEntry.quantity})` : 'Add to order'}</button>
                </div>
            </article>
        `;
    }).join('');
}

function renderMerchantKioskCart() {
    const cartItems = document.getElementById('merchantKioskCartItems');
    if (!cartItems) return;

    const entries = [...merchantKioskCart.values()];
    const itemCount = entries.reduce((count, entry) => count + entry.quantity, 0);
    const subtotal = entries.reduce((sum, entry) => sum + entry.item.price * entry.quantity, 0);
    const cartPanel = document.getElementById('merchantKioskCartPanel');
    cartPanel.classList.toggle('has-items', itemCount > 0);
    cartPanel.hidden = itemCount === 0;
    document.querySelector('.merchant-kiosk-workspace').classList.toggle('has-kiosk-cart', itemCount > 0);
    document.getElementById('merchantKioskHeaderCount').textContent = itemCount;
    document.getElementById('merchantKioskCartCount').textContent = `${itemCount} ${itemCount === 1 ? 'item' : 'items'}`;
    document.getElementById('merchantKioskSubtotal').textContent = formatMerchantCurrency(subtotal);
    document.getElementById('merchantKioskPlaceOrder').disabled = itemCount === 0 || !merchantStoreIsOpen;
    cartItems.innerHTML = entries.length === 0
        ? '<div class="merchant-kiosk-cart-empty">Your basket is empty.</div>'
        : entries.map(({ item, quantity }) => `
            <div class="merchant-kiosk-cart-item">
                <div class="merchant-kiosk-cart-item-info"><strong>${escapeMerchantText(item.name)}</strong><small>${formatMerchantCurrency(item.price)} each</small></div>
                <div class="merchant-kiosk-quantity">
                    <button type="button" data-kiosk-quantity="decrease" data-kiosk-item="${item.id}" aria-label="Remove one ${escapeMerchantText(item.name)}">−</button>
                    <span>${quantity}</span>
                    <button type="button" data-kiosk-quantity="increase" data-kiosk-item="${item.id}" aria-label="Add one ${escapeMerchantText(item.name)}">+</button>
                </div>
            </div>
        `).join('');
}

document.getElementById('merchantKioskSearch')?.addEventListener('input', event => {
    merchantKioskSearchTerm = event.target.value.trim().toLowerCase();
    renderMerchantKioskProducts();
});

document.getElementById('merchantKioskCategories')?.addEventListener('click', event => {
    const button = event.target.closest('[data-kiosk-category]');
    if (!button) return;
    merchantKioskCategory = button.dataset.kioskCategory;
    renderMerchantKioskCategories();
    renderMerchantKioskProducts();
});

document.getElementById('merchantKioskProducts')?.addEventListener('click', event => {
    const button = event.target.closest('[data-kiosk-add]');
    if (!button || !merchantStoreIsOpen) return;
    const item = merchantMenuItems.find(product => product.id === Number(button.dataset.kioskAdd) && product.active);
    if (!item) return;
    const entry = merchantKioskCart.get(item.id) || { item, quantity: 0 };
    entry.quantity += 1;
    merchantKioskCart.set(item.id, entry);
    renderMerchantKioskCart();
    renderMerchantKioskProducts();
});

document.getElementById('merchantKioskCartItems')?.addEventListener('click', event => {
    const button = event.target.closest('[data-kiosk-quantity]');
    if (!button) return;
    const itemId = Number(button.dataset.kioskItem);
    const entry = merchantKioskCart.get(itemId);
    if (!entry) return;
    entry.quantity += button.dataset.kioskQuantity === 'increase' ? 1 : -1;
    if (entry.quantity <= 0) merchantKioskCart.delete(itemId);
    renderMerchantKioskCart();
    renderMerchantKioskProducts();
});

document.getElementById('merchantKioskSearch')?.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
        event.target.value = '';
        merchantKioskSearchTerm = '';
        renderMerchantKioskProducts();
    }
});

function renderMerchantActiveOrders() {
    const list = document.getElementById('merchantActiveOrderList');
    if (!list) return;

    const activeStatuses = new Set(['new', 'preparing', 'ready']);
    const activeOrders = merchantActiveOrders.filter(order => activeStatuses.has(order.status));
    document.getElementById('merchantActiveOrdersBadge').textContent = activeOrders.length;
    document.getElementById('merchantActiveOrdersNavCount').textContent = activeOrders.length;
    list.innerHTML = '';
    const search = document.getElementById('merchantActiveOrderSearch').value.trim().toLowerCase();
    const statusFilter = document.getElementById('merchantActiveOrderFilter').value;
    const filteredOrders = activeOrders.filter(order =>
        (statusFilter === 'all' || order.status === statusFilter) &&
        `${order.id} ${order.customer} ${order.items}`.toLowerCase().includes(search)
    );

    if (filteredOrders.length === 0) {
        const hasFilters = Boolean(search) || statusFilter !== 'all';
        list.innerHTML = `<div class="merchant-active-orders-empty">${hasFilters ? 'No active orders match your filters.' : 'No active orders right now.'}</div>`;
        return;
    }

    filteredOrders.forEach(order => {
        const statusLabel = { new: 'New order', preparing: 'Preparing', ready: 'Ready for pickup' }[order.status];
        const queue = getOrderQueueProjection(order.status);
        const activeDelivery = merchantDeliveries.find(delivery =>
            delivery.order === order.id && merchantActiveDeliveryStatuses.includes(delivery.status)
        );
        const actions = order.status === 'new'
            ? '<button class="danger" type="button" data-active-order-action="decline">Decline</button><button class="primary" type="button" data-active-order-action="accept">Accept order</button>'
            : order.status === 'preparing'
                ? '<button class="primary" type="button" data-active-order-action="ready">Mark ready</button>'
                : order.fulfillment === 'delivery'
                    ? activeDelivery
                        ? `<span class="merchant-muted">Rider ${escapeMerchantText(merchantDeliveryStatusLabels[activeDelivery.status].toLowerCase())}</span>`
                        : '<button class="primary" type="button" data-active-order-action="dispatch">Dispatch rider</button>'
                    : '<button class="primary" type="button" data-active-order-action="complete">Complete</button>';
        const card = document.createElement('article');
        card.className = 'merchant-active-order';
        card.dataset.orderId = order.id;
        card.innerHTML = `
            <div class="merchant-active-order-main">
                <div class="merchant-active-order-heading"><strong>${escapeMerchantText(order.id)}</strong><span>${escapeMerchantText(order.customer)}</span>${order.merchant ? `<span>${escapeMerchantText(order.merchant)}</span>` : ''}${order.table ? `<span>Table ${escapeMerchantText(order.table)}</span>` : ''}<span>${order.fulfillment === 'delivery' ? 'Delivery' : 'Dine-in'}</span><span>Received ${escapeMerchantText(order.received)}</span></div>
                <div class="merchant-active-order-details">${escapeMerchantText(order.items)}</div>
                ${order.fulfillment === 'delivery' ? `<div class="merchant-active-order-details">${escapeMerchantText(order.deliveryAddress || 'Delivery address required')}</div>` : ''}
            </div>
            <span class="merchant-order-status ${order.status}">${statusLabel}</span>
            <span class="merchant-order-status">${escapeMerchantText(queue.queueLabel)} · ${escapeMerchantText(queue.nextAction)}</span>
            <div class="merchant-active-order-total">${escapeMerchantText(order.total)}</div>
            <div class="merchant-active-order-actions">${actions}</div>
        `;
        list.appendChild(card);
    });
}

function refreshMerchantActiveOrderView() {
    if (merchantServerActiveOrdersLoaded) renderMerchantServerActiveOrders();
    else renderMerchantActiveOrders();
}

document.getElementById('merchantActiveOrderSearch').addEventListener('input', refreshMerchantActiveOrderView);
document.getElementById('merchantActiveOrderFilter').addEventListener('change', refreshMerchantActiveOrderView);

document.getElementById('merchantActiveOrderList')?.addEventListener('click', event => {
    const liveButton = event.target.closest('[data-live-order-status]');
    if (liveButton) {
        const orderId = liveButton.dataset.liveOrderId;
        const status = liveButton.dataset.liveOrderStatus;
        if (status === 'cancelled') {
            popupConfirm('Cancel this order?', `Order ${orderId} will be cancelled.`, 'Cancel order', 'destructive').then(confirmed => {
                if (confirmed) void updateMerchantServerActiveOrder(orderId, status);
            });
        } else {
            void updateMerchantServerActiveOrder(orderId, status);
        }
        return;
    }
    const button = event.target.closest('[data-active-order-action]');
    const card = button?.closest('[data-order-id]');
    if (!button || !card) return;

    const order = merchantActiveOrders.find(item => item.id === card.dataset.orderId);
    if (!order) return;

    const action = button.dataset.activeOrderAction;
    if (action === 'dispatch') {
        navigateMerchantView('assigned-riders');
        const orderSelect = document.getElementById('merchantDeliveryOrder');
        orderSelect.value = order.id;
        updateMerchantAssignmentOrder();
        document.getElementById('merchantDeliveryPartner').focus();
        return;
    }
    const nextStatus = { accept: 'preparing', ready: 'ready', complete: 'completed', decline: 'declined' }[action];
    if (!nextStatus) return;

    const reason = action === 'decline'
        ? prompt(`Enter a reason for declining order ${order.id}:`)?.trim()
        : '';
    if (action === 'decline' && !reason) {
        showToast('A reason is required to decline an order.');
        return;
    }
    const updatedOrder = {
        ...order,
        status: nextStatus,
        statusHistory: [
            ...(order.statusHistory || []),
            {
                status: nextStatus,
                at: new Date().toISOString(),
                actor: 'Merchant staff',
                ...(reason ? { reason } : {})
            }
        ]
    };
    if (action === 'complete' || action === 'decline') {
        const nextActiveOrders = merchantActiveOrders.filter(item => item.id !== order.id);
        const nextPastOrders = [{
            ...updatedOrder,
            date: `Today, ${order.received}`,
            items: order.table ? `Table ${order.table} - ${order.items}` : order.items,
            total: order.total,
            status: action === 'complete' ? 'Delivered' : 'Cancelled',
            statusColor: action === 'complete' ? '#019E81' : '#ff4757',
            ...(reason ? { cancellationReason: reason } : {})
        }, ...dummyPastOrders];
        if (!saveMerchantCollections({
            kiryaMerchantActiveOrders: nextActiveOrders,
            kiryaMerchantPastOrders: nextPastOrders
        })) return;
        merchantActiveOrders = nextActiveOrders;
        dummyPastOrders = nextPastOrders;
    } else {
        const nextActiveOrders = merchantActiveOrders.map(item => item.id === order.id ? updatedOrder : item);
        if (!saveMerchantCollection('kiryaMerchantActiveOrders', nextActiveOrders)) return;
        merchantActiveOrders = nextActiveOrders;
    }
    renderCustomerOrders();
    renderMerchantActiveOrders();
    populateMerchantAssignmentOptions();
    updateMerchantOrderMetrics();
    showToast(`Order ${order.id} ${action === 'decline' ? 'declined' : action === 'complete' ? 'completed' : nextStatus === 'ready' ? 'marked ready' : 'accepted'}.`);
});

async function updateMerchantServerActiveOrder(orderId, status) {
    const finishActivity = beginAppActivity('Updating the order…');
    try {
        const { updateMerchantOrderStatus } = await import('./modules/customer-auth.js');
        await updateMerchantOrderStatus(orderId, status);
        showToast(`Order ${orderId} updated.`);
        await refreshMerchantServerActiveOrders();
    } catch (error) {
        console.error('Unable to update merchant active order.', error);
        showToast(error.message || 'The order status could not be updated.');
    } finally {
        finishActivity();
    }
}

let dummyPastOrders = loadMerchantCollection('kiryaMerchantPastOrders', [], order =>
    order && typeof order.id === 'string' && typeof order.date === 'string' &&
    typeof order.items === 'string' && typeof order.total === 'string' &&
    /\d/.test(order.total) &&
    ['Delivered', 'Cancelled'].includes(order.status)
);

function getMerchantAnalyticsSnapshot() {
    const activeOrders = merchantActiveOrders.filter(order => ['new', 'preparing', 'ready'].includes(order.status));
    const orderStatus = {
        New: merchantActiveOrders.filter(order => order.status === 'new').length,
        Preparing: merchantActiveOrders.filter(order => order.status === 'preparing').length,
        Ready: merchantActiveOrders.filter(order => order.status === 'ready').length,
        Delivered: dummyPastOrders.filter(order => order.status === 'Delivered').length,
        Cancelled: dummyPastOrders.filter(order => order.status === 'Cancelled').length
    };
    const amountForStatus = status => [...activeOrders, ...dummyPastOrders]
        .filter(order => status === 'In progress'
            ? ['new', 'preparing', 'ready'].includes(order.status)
            : order.status.toLowerCase() === status.toLowerCase())
        .reduce((sum, order) => sum + Number(order.total.replace(/[^\d.]/g, '')), 0);
    const categories = merchantMenuItems.reduce((counts, item) => {
        const category = item.category || 'Other';
        counts[category] = (counts[category] || 0) + 1;
        return counts;
    }, {});

    return {
        statusLabels: Object.keys(orderStatus),
        statusValues: Object.values(orderStatus),
        valueLabels: ['In progress', 'Delivered', 'Cancelled'],
        values: ['In progress', 'Delivered', 'Cancelled'].map(amountForStatus),
        categoryLabels: Object.keys(categories),
        categoryValues: Object.values(categories)
    };
}

function updateMerchantAnalytics() {
    const analytics = getMerchantAnalyticsSnapshot();
    if (dailySalesChartInstance) {
        dailySalesChartInstance.data.labels = analytics.valueLabels;
        dailySalesChartInstance.data.datasets[0].data = analytics.values;
        dailySalesChartInstance.update();
    }
    if (topItemsChartInstance) {
        topItemsChartInstance.data.labels = analytics.categoryLabels;
        topItemsChartInstance.data.datasets[0].data = analytics.categoryValues;
        topItemsChartInstance.update();
    }
    if (orderStatusChartInstance) {
        orderStatusChartInstance.data.labels = analytics.statusLabels;
        orderStatusChartInstance.data.datasets[0].data = analytics.statusValues;
        orderStatusChartInstance.update();
    }
}

function updateMerchantOrderMetrics() {
    const orderCount = merchantActiveOrders.length + dummyPastOrders.length;
    const salesTotal = [...merchantActiveOrders, ...dummyPastOrders].reduce((sum, order) =>
        sum + Number(order.total.replace(/[^\d.]/g, '')), 0
    );
    const activeRiderAssignments = merchantDeliveries.filter(delivery =>
        merchantActiveDeliveryStatuses.includes(delivery.status)
    ).length;
    const availableRiders = merchantPartners.filter(partner =>
        partner.status === 'active' &&
        partner.availability === 'available' &&
        merchantPartnerWorkload(partner) === 0
    ).length;
    document.getElementById('merchantSalesTotal').textContent = formatMerchantCurrency(salesTotal);
    document.getElementById('merchantOrdersTotal').textContent = orderCount;
    document.getElementById('merchantCustomerMetric').textContent = merchantCustomers.length;
    document.getElementById('merchantCustomerCount').textContent = merchantCustomers.length;
    document.getElementById('merchantAssignedRidersCount').textContent = activeRiderAssignments;
    document.getElementById('merchantActiveRiderAssignmentsMetric').textContent = activeRiderAssignments;
    document.getElementById('merchantCancelledOrdersMetric').textContent =
        dummyPastOrders.filter(order => order.status === 'Cancelled').length;
    document.getElementById('merchantDeliveredAssignmentsMetric').textContent =
        merchantDeliveries.filter(delivery => delivery.status === 'delivered').length;
    document.getElementById('merchantAvailableRidersMetric').textContent = availableRiders;
    const salesGoalProgress = Math.min(100, salesTotal / 2_000_000 * 100);
    const ordersGoalProgress = Math.min(100, orderCount);
    document.getElementById('merchantSalesGoal').value = salesGoalProgress;
    document.getElementById('merchantSalesGoalValue').innerHTML = `${formatMerchantCurrency(salesTotal)} <small>of UGX 2,000,000</small>`;
    document.getElementById('merchantSalesGoalPercent').textContent = `${salesGoalProgress.toFixed(1)}% of the order value goal`;
    document.getElementById('merchantOrdersGoal').value = ordersGoalProgress;
    document.getElementById('merchantOrdersGoalValue').innerHTML = `${orderCount} <small>of 100 orders</small>`;
    document.getElementById('merchantOrdersGoalPercent').textContent = `${ordersGoalProgress}% of the orders goal`;
    if (dailySalesChartInstance || topItemsChartInstance || orderStatusChartInstance) updateMerchantAnalytics();
}

async function renderMerchantOrders() {
    merchantOrdersList.innerHTML = '';
    const search = document.getElementById('merchantPastOrderSearch').value.trim().toLowerCase();
    const status = document.getElementById('merchantPastOrderFilter').value;
    let orders;
    try {
        const { listMerchantOrders } = await import('./modules/customer-auth.js');
        orders = await listMerchantOrders();
    } catch (error) {
        console.error('Unable to load merchant order history.', error);
        merchantOrdersList.innerHTML = `<tr><td class="merchant-record-empty" colspan="7">${escapeMerchantText(error.message || 'Order history could not be loaded.')}</td></tr>`;
        return;
    }
    const filtered = orders.filter(order => {
        const orderStatus = order.status === 'delivered' ? 'Delivered' : order.status === 'cancelled' ? 'Cancelled' : '';
        const items = formatOrderItems(order.items);
        return (status === 'all' || orderStatus === status) &&
            `${order.id} ${order.createdAt || ''} ${order.customerName || ''} ${items}`.toLowerCase().includes(search) &&
            ['delivered', 'cancelled'].includes(order.status);
    });
    merchantOrdersList.innerHTML = filtered.length
        ? filtered.map(order => {
            const orderTimeline = (order.statusHistory || []).map(item => {
                const labels = { new: 'New', preparing: 'Preparing', ready: 'Ready', delivered: 'Delivered', cancelled: 'Cancelled' };
                return `<li><strong>${escapeMerchantText(labels[item.status] || item.status)}</strong> - ${escapeMerchantText(item.at ? new Date(item.at).toLocaleString() : 'Timestamp pending')}<span>${escapeMerchantText(item.actorRole || 'Merchant staff')}</span>${item.reason ? `<p>${escapeMerchantText(item.reason)}</p>` : ''}</li>`;
            }).join('');
            const orderStatus = order.status === 'delivered' ? 'Delivered' : 'Cancelled';
            const items = formatOrderItems(order.items);
            return `
            <tr>
              <td>${escapeMerchantText(order.id)}</td><td>${escapeMerchantText(order.createdAt ? new Date(order.createdAt).toLocaleString() : '—')}</td>
              <td>${escapeMerchantText(order.customerName || '—')}</td>
              <td>${escapeMerchantText(order.fulfillment === 'delivery' ? 'Delivery' : 'Dine-in')}</td>
              <td>${items || '—'}</td><td>${formatMerchantCurrency(order.total)}</td>
              <td><span class="merchant-status-pill ${orderStatus === 'Delivered' ? 'delivered' : 'cancelled'}">${escapeMerchantText(orderStatus)}</span>${orderTimeline ? `<details class="merchant-customer-history"><summary>Order timeline</summary><ul>${orderTimeline}</ul></details>` : ''}${order.cancellationReason ? `<p>${escapeMerchantText(order.cancellationReason)}</p>` : ''}</td>
            </tr>
        `}).join('')
        : '<tr><td class="merchant-record-empty" colspan="7">No orders match your filters.</td></tr>';
}

document.getElementById('merchantPastOrderSearch').addEventListener('input', renderMerchantOrders);
document.getElementById('merchantPastOrderFilter').addEventListener('change', renderMerchantOrders);

function openMerchantOrders() {
    setMerchantNavView('orders');
    renderMerchantOrders();
    merchantOrdersScreen.classList.add('active');
}

function openMerchantActiveOrders() {
    [merchantKioskScreen, merchantMenuScreen, merchantEditItemScreen, merchantOrdersScreen]
        .forEach(screen => screen?.classList.remove('active'));
    setMerchantNavView('active-orders');
    merchantActiveOrdersScreen?.classList.add('active');
    void refreshMerchantServerActiveOrders();
}

renderMerchantActiveOrders();
updateMerchantOrderMetrics();

window.addEventListener('storage', event => {
    if (event.key === 'kiryaMarketplaceOffers') {
        try {
            const offers = event.newValue === null ? marketplaceOfferSeed : JSON.parse(event.newValue);
            if (!Array.isArray(offers) || !offers.every(isValidMarketplaceOffer)) throw new Error('Saved marketplace offers have an invalid format.');
            marketplaceOffers = offers;
            renderMarketplaceMapOffers();
            renderAdminMarketplaceMap();
            renderAdminMarketplaceRequests();
            renderAdminMarketplaceAudit();
            renderAdminNav();
            renderMerchantMarketplaceNotifications();
        } catch (error) {
            console.error('Unable to synchronize marketplace offers.', error);
            showToast('A marketplace update could not be synchronized in this tab.');
        }
        return;
    }
    if (event.key === riderLocationStorageKey) {
        refreshLiveRiderMaps();
        return;
    }
    const collectionKey = event.key;
    if (!collectionKey || !collectionKey.startsWith('kiryaMerchant')) return;
    if (collectionKey === 'kiryaMerchantProfile') {
        try {
            const profile = event.newValue === null ? {} : JSON.parse(event.newValue);
            if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
                throw new Error('Saved merchant profile is invalid.');
            }
            merchantProfile = {
                name: typeof profile.name === 'string' && profile.name.trim() ? profile.name.trim() : '',
                category: ['Restaurant', 'Pharmacy', 'Bar', 'Grocery', 'Retail', 'Other'].includes(profile.category) ? profile.category : '',
                phone: typeof profile.phone === 'string' ? profile.phone : '',
                address: typeof profile.address === 'string' ? profile.address : merchantPickupAddress,
                location: getVendorLocationNode(profile.location)
                    ? {
                        region: profile.location.region,
                        district: profile.location.district,
                        town: profile.location.town,
                        landmark: profile.location.landmark,
                        directions: typeof profile.location.directions === 'string' ? profile.location.directions : ''
                    }
                    : null,
                serviceAreas: Array.isArray(profile.serviceAreas)
                    ? profile.serviceAreas.filter(area => getAllVendorServiceAreaIds().includes(area))
                    : []
            };
            if (merchantProfile.address) merchantPickupAddress = merchantProfile.address;
            document.getElementById('merchantBusinessName').value = merchantProfile.name;
            document.getElementById('merchantBusinessCategory').value = merchantProfile.category;
            document.getElementById('merchantBusinessPhone').value = merchantProfile.phone;
            document.getElementById('merchantPickupAddress').value = merchantPickupAddress;
            document.getElementById('merchantStoreDirections').value = merchantProfile.location?.directions || '';
            populateVendorLocationFields(merchantProfile.location || {});
            renderVendorServiceAreaOptions(merchantProfile.serviceAreas);
            updateMerchantPickupMarkers();
            updateRiderPickupDestination();
            updateRiderPickupRoute(riderLocationMarker?.getLatLng() || null);
        } catch (error) {
            console.error('Unable to synchronize the merchant profile.', error);
            showToast('The updated business profile could not be loaded.');
        }
        return;
    }
    if (collectionKey === 'kiryaMerchantPickupAddress') {
        try {
            const address = event.newValue === null ? '' : JSON.parse(event.newValue);
            if (typeof address !== 'string') throw new Error('Saved pickup address is not text.');
            merchantPickupAddress = address;
            merchantProfile = { ...merchantProfile, address };
            document.getElementById('merchantPickupAddress').value = address;
            document.getElementById('merchantPickupAddressStatus').textContent = address
                ? 'Pickup location is saved and will be included in new delivery orders.'
                : 'Add the store address before sending rider offers.';
            updateMerchantPickupMarkers();
            updateRiderPickupDestination();
            updateRiderPickupRoute(riderLocationMarker?.getLatLng() || null);
        } catch (error) {
            console.error('Unable to synchronize the merchant pickup address.', error);
            showToast('The updated rider pickup location could not be loaded.');
        }
        return;
    }
    if (collectionKey === 'kiryaMerchantPickupCoordinates') {
        try {
            const coordinates = event.newValue === null ? null : JSON.parse(event.newValue);
            if (coordinates !== null && (!coordinates || !Number.isFinite(coordinates.latitude) ||
                Math.abs(coordinates.latitude) > 90 || !Number.isFinite(coordinates.longitude) ||
                Math.abs(coordinates.longitude) > 180)) {
                throw new Error('Saved pickup coordinates are invalid.');
            }
            merchantPickupCoordinates = coordinates;
            updateMerchantPickupMarkers();
            updateRiderPickupDestination();
            updateRiderPickupRoute(riderLocationMarker?.getLatLng() || null);
            const status = document.getElementById('merchantPickupAddressStatus');
            if (status) status.textContent = merchantPickupAddress
                ? coordinates ? 'Pickup address and map pin are saved for new rider offers.' : 'Pickup location is saved and will be included in new delivery orders.'
                : 'Add the store address before sending rider offers.';
        } catch (error) {
            console.error('Unable to synchronize the merchant pickup coordinates.', error);
            showToast('The updated pickup map location could not be loaded.');
        }
        return;
    }
    let records;
    try {
        records = event.newValue === null ? [] : JSON.parse(event.newValue);
        if (!Array.isArray(records)) throw new Error(`Saved ${collectionKey} data is not a list.`);
    } catch (error) {
        console.error(`Unable to synchronize merchant data for ${collectionKey}.`, error);
        showToast('A merchant update could not be synchronized in this tab.');
        return;
    }
    if (collectionKey === 'kiryaMerchantActiveOrders') merchantActiveOrders = records;
    else if (collectionKey === 'kiryaMerchantPastOrders') dummyPastOrders = records;
    else if (collectionKey === 'kiryaMerchantCustomers') merchantCustomers = records;
    else if (collectionKey === 'kiryaMerchantDeliveries') merchantDeliveries = records;
    else if (collectionKey === 'kiryaMerchantPartners') {
        merchantPartners = records.map(partner => ({
            ...partner,
            availability: ['available', 'off-duty'].includes(partner.availability) ? partner.availability : 'off-duty',
            verificationStatus: ['verified', 'pending', 'rejected'].includes(partner.verificationStatus) ? partner.verificationStatus : 'verified',
            adminAudit: Array.isArray(partner.adminAudit) ? partner.adminAudit : []
        }));
    } else return;

    renderMerchantActiveOrders();
    renderAdminRiderReview();
    renderAdminMarketplacePayouts();
    renderAdminMarketplaceAudit();
    renderAdminMarketplaceMap();
    if (merchantAssignedRidersScreen?.classList.contains('active')) renderMerchantDeliveries();
    if (merchantDeliveryScreen?.classList.contains('active')) renderMerchantPartners();
    if (merchantCustomersScreen?.classList.contains('active')) renderMerchantCustomers();
    renderMerchantAssignmentOptions();
    updateMerchantOrderMetrics();
    renderAdminMarketplaceMap();
    if (dailySalesChartInstance || topItemsChartInstance || orderStatusChartInstance) updateMerchantAnalytics();
    renderCustomerOrders();
});

const profilePic = document.getElementById('profilePic');
const profilePicInput = document.getElementById('profilePicInput');
const profilePictureStatus = document.getElementById('profilePictureStatus');

if(profilePic && profilePicInput) {
    profilePic.addEventListener('click', () => {
        profilePicInput.click();
    });

    profilePic.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            profilePicInput.click();
        }
    });

    profilePicInput.addEventListener('change', async event => {
        const file = event.currentTarget.files?.[0];
        if (!file) return;

        profilePicInput.disabled = true;
        profilePic.setAttribute('aria-busy', 'true');
        if (profilePictureStatus) profilePictureStatus.textContent = 'Preparing and uploading your photo…';
        try {
            const { uploadCustomerProfilePhoto } = await import('./modules/customer-auth.js');
            const result = await uploadCustomerProfilePhoto(file);
            renderCustomerProfileAvatar(result.photoURL);
            if (profilePictureStatus) profilePictureStatus.textContent = 'Profile picture saved.';
            showToast('Profile picture saved.');
        } catch (error) {
            console.error('Unable to save the customer profile picture.', error);
            const message = error.message || 'The profile picture could not be uploaded.';
            if (profilePictureStatus) profilePictureStatus.textContent = message;
            showToast(message);
        } finally {
            profilePicInput.value = '';
            profilePicInput.disabled = false;
            profilePic.removeAttribute('aria-busy');
        }
    });
    updateMerchantAnalytics();
}

/* Saved Addresses Screen Logic */
const savedAddressScreen = document.getElementById('savedAddressScreen');
const savedAddressBackBtn = document.getElementById('savedAddressBackBtn');
const profileSavedAddressesBtn = document.getElementById('profileSavedAddressesBtn');

if(profileSavedAddressesBtn && savedAddressScreen) {
    profileSavedAddressesBtn.addEventListener('click', () => {
        savedAddressScreen.classList.add('active');
    });
}
if(savedAddressBackBtn && savedAddressScreen) {
    savedAddressBackBtn.addEventListener('click', () => {
        savedAddressScreen.classList.remove('active');
    });
}

/* Ad Banner Rotator Logic */
function initAdBanner() {
    const adContainer = document.getElementById('ad-container');
    if (!adContainer) return;

    const banners = adContainer.querySelectorAll('.ad-banner');
    if (banners.length <= 1) return;

    let currentIndex = 0;

    setInterval(() => {
        banners[currentIndex].classList.remove('active');
        currentIndex = (currentIndex + 1) % banners.length;
        banners[currentIndex].classList.add('active');
    }, 5000); // Change every 5 seconds
}

const legacyFormDialogByForm = new WeakMap();

function openLegacyFormDialog(form) {
    if (!form) return;
    let dialog = legacyFormDialogByForm.get(form);
    if (!dialog) {
        dialog = document.createElement('dialog');
        dialog.className = 'form-modal legacy-form-modal';
        dialog.setAttribute('aria-label', form.querySelector('h3, h4')?.textContent || 'Edit record');
        const panel = document.createElement('div');
        panel.className = 'form-modal-panel';
        const header = document.createElement('header');
        header.className = 'form-modal-header';
        const heading = document.createElement('h2');
        heading.textContent = form.querySelector('h3, h4')?.textContent || 'Edit record';
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'form-modal-close';
        close.setAttribute('aria-label', 'Close form');
        close.textContent = '×';
        close.addEventListener('click', () => dialog.close());
        header.append(heading, close);
        panel.append(header, form);
        dialog.appendChild(panel);
        dialog.addEventListener('click', event => {
            if (event.target === dialog) dialog.close();
        });
        document.body.appendChild(dialog);
        legacyFormDialogByForm.set(form, dialog);
    }
    form.hidden = false;
    if (!dialog.open) dialog.showModal();
}

function closeLegacyFormDialog(form) {
    const dialog = form && legacyFormDialogByForm.get(form);
    if (dialog?.open) dialog.close();
}

const sectionActionStorageKey = 'kiryaSectionActionsV1';

function getSectionActionRecords() {
    try {
        const records = JSON.parse(localStorage.getItem(sectionActionStorageKey) || '{}');
        if (!records || typeof records !== 'object' || Array.isArray(records)) {
            throw new Error('Saved section records have an invalid format.');
        }
        return records;
    } catch (error) {
        console.error('Unable to load saved section action records.', error);
        throw new Error('Saved records could not be loaded. Check this browser’s storage and try again.');
    }
}

function renderSectionActionRecords(container, recordKey) {
    const shelfId = `section-action-records-${recordKey.replace(/[^a-z0-9_-]/gi, '-')}`;
    container.querySelector(`[data-action-records="${shelfId}"]`)?.remove();
    let records;
    try {
        records = getSectionActionRecords()[recordKey] || [];
    } catch (error) {
        showToast(error.message || 'Saved section records could not be loaded.');
        return;
    }
    if (!records.length) return;
    const shelf = document.createElement('div');
    shelf.className = 'page-action-records';
    shelf.dataset.actionRecords = shelfId;
    records.slice(-5).reverse().forEach(record => {
        const row = document.createElement('article');
        row.className = 'page-action-record';
        const title = document.createElement('strong');
        title.textContent = record.title;
        const date = document.createElement('small');
        date.textContent = new Date(record.createdAt).toLocaleString();
        row.append(title, date);
        shelf.appendChild(row);
    });
    const toolbar = container.querySelector(':scope > .page-header-toolbar');
    if (toolbar) toolbar.after(shelf);
}

function saveSectionActionRecord(container, recordKey, title, values = {}) {
    const records = getSectionActionRecords();
    const summary = Object.entries(values)
        .filter(([key, value]) => !['image', 'photo', 'document', 'file'].includes(key.toLowerCase()) &&
            typeof value !== 'object' && value !== '')
        .map(([, value]) => String(value))
        .slice(0, 2)
        .join(' · ');
    records[recordKey] = [
        ...(Array.isArray(records[recordKey]) ? records[recordKey] : []),
        { title: summary ? `${title}: ${summary}` : title, createdAt: new Date().toISOString() }
    ].slice(-25);
    localStorage.setItem(sectionActionStorageKey, JSON.stringify(records));
    renderSectionActionRecords(container, recordKey);
}

const actionField = (name, label, options = {}) => ({ name, label, ...options });
const selectActionField = (name, label, options, required = true) =>
    actionField(name, label, { type: 'select', options, required });
const ugxActionField = (name, label, required = true) =>
    actionField(name, label, { type: 'number', min: 0, max: 100000000, step: 1, required });

function getSectionActionForm(action, context = {}) {
    const common = {
        adminManualOrder: [
            actionField('customerName', 'Customer name', { required: true }),
            actionField('phone', 'Customer phone', { type: 'tel', required: true, autocomplete: 'tel' }),
            selectActionField('merchantId', 'Store', adminVendors.map(vendor => ({
                value: vendor.id,
                label: `${vendor.name} · ${vendor.status || 'pending'}`
            }))),
            selectActionField('fulfillment', 'Fulfilment', [{ value: 'delivery', label: 'Delivery' }, { value: 'dine-in', label: 'Dine-in' }]),
            actionField('address', 'Delivery landmark / table reference', { required: true }),
            actionField('items', 'Menu items and quantities', {
                type: 'textarea',
                required: true,
                placeholder: 'Chicken biryani x 2; Fresh juice x 1',
                help: 'Use exact approved menu item names, formatted as Dish name x quantity; separate items with semicolons or new lines.'
            }),
            ugxActionField('total', 'Expected total (UGX, optional)', false),
            selectActionField('payment', 'Payment', [{ value: 'cod', label: 'Cash on delivery' }, { value: 'momo', label: 'Mobile Money (record only)' }])
        ],
        adminStore: [
            actionField('storePhoto', 'Store photo', { type: 'file', accept: 'image/jpeg,image/png,image/webp', help: 'This one image is used for both the store profile and cover. JPEG, PNG, or WebP; images larger than 1 MB are compressed automatically.' }),
            actionField('name', 'Store name', { required: true, maxLength: 120 }),
            selectActionField('category', 'Business type', ['Restaurant', 'Grocery', 'Retail', 'Pharmacy', 'Bar'].map(value => ({ value, label: value }))),
            actionField('phone', 'Owner phone', { type: 'tel', required: true }),
            actionField('address', 'Street / area address', { required: true, maxLength: 300 }),
            selectActionField('regionId', 'Region', [
                { value: '', label: 'Choose region' },
                ...adminDeliveryLocationNodes.filter(node => node.type === 'region' && node.active)
                    .map(node => ({ value: node.id, label: node.name }))
            ]),
            selectActionField('districtId', 'District', [
                { value: '', label: 'Choose district' },
                ...adminDeliveryLocationNodes.filter(node => node.type === 'district' && node.active)
                    .map(node => ({ value: node.id, label: node.name }))
            ]),
            selectActionField('townId', 'Town / city', [
                { value: '', label: 'Choose town / city' },
                ...adminDeliveryLocationNodes.filter(node => ['town', 'city'].includes(node.type) && node.active)
                    .map(node => ({ value: node.id, label: node.name }))
            ]),
            selectActionField('landmarkId', 'Landmark', [
                { value: '', label: 'Choose landmark' },
                ...adminDeliveryLocationNodes.filter(node => node.type === 'landmark' && node.active)
                    .map(node => ({ value: node.id, label: node.name }))
            ]),
            selectActionField('managementMode', 'Management mode', [
                { value: 'self_serve', label: 'Self-Serve' },
                { value: 'admin_managed', label: 'Admin-Managed' }
            ]),
            actionField('commissionPercent', 'Commission (%)', { type: 'number', min: 0, max: 100, step: 1, required: true, defaultValue: 0 }),
            ugxActionField('deliveryFee', 'Delivery fee (UGX)'),
            ugxActionField('minimumOrder', 'Minimum order (UGX)'),
            selectActionField('payoutMethod', 'Payout details', [
                { value: '', label: 'Add payout details later' },
                { value: 'momo', label: 'MTN / Airtel MoMo' },
                { value: 'bank', label: 'Bank' }
            ], false),
            actionField('payoutPhone', 'MoMo number'),
            actionField('payoutAccountName', 'Registered payout name'),
            actionField('bankName', 'Bank name'),
            actionField('bankAccount', 'Bank account number'),
            selectActionField('menuCategoryId', 'First menu category (optional)', [
                { value: '', label: 'Skip menu setup for now' },
                ...customerCategories.filter(category => category.kind === 'cuisine')
                    .map(category => ({
                        value: category.id,
                        label: category.name,
                        image: getProductPhotoSource(category.image)
                    }))
            ], false),
            selectActionField('menuTemplateId', 'First menu item (optional)', [
                { value: '', label: 'Choose menu category first' }
            ], false),
            ugxActionField('menuStorePrice', 'Store price (UGX, optional)', false)
        ],
        adminActivateMerchant: [
            selectActionField('merchantId', 'Store', adminVendors.map(vendor => ({
                value: vendor.id,
                label: `${vendor.name} · ${vendor.status || 'pending'}`
            })))
        ],
        adminRider: [
            actionField('name', 'Full name', { required: true, autocomplete: 'name' }),
            actionField('phone', 'Phone', { type: 'tel', required: true, autocomplete: 'tel' }),
            actionField('email', 'Rider sign-in email', { type: 'email', required: true, autocomplete: 'email' }),
            selectActionField('vehicle', 'Vehicle type', [
                { value: 'Motorcycle', label: 'Boda-Boda' },
                { value: 'Car', label: 'Car' },
                { value: 'Bicycle', label: 'Bicycle' }
            ]),
            actionField('plate', 'Number plate'),
            actionField('area', 'Service area', { required: true }),
            ugxActionField('cashFloatLimit', 'COD cash float limit (UGX)'),
            actionField('ninPhoto', 'National ID photo (optional)', { type: 'file', accept: 'image/jpeg,image/png,image/webp' }),
            actionField('permitPhoto', 'Class A riding permit photo (optional)', { type: 'file', accept: 'image/jpeg,image/png,image/webp' }),
            actionField('permitExpiry', 'Permit expiry date', { type: 'date' })
        ],
        adminCustomer: [
            actionField('name', 'Customer name', { required: true, autocomplete: 'name' }),
            actionField('phone', 'Phone (+256)', { type: 'tel', required: true, autocomplete: 'tel' }),
            actionField('email', 'Email', { type: 'email', autocomplete: 'email' }),
            actionField('address', 'Saved landmark / address', { required: true }),
            ugxActionField('walletCredit', 'Initial wallet credit record (UGX)', true)
        ],
        adminProduct: [
            selectActionField('merchantId', 'Store', adminVendors.map(vendor => ({
                value: vendor.id,
                label: `${vendor.name} · ${vendor.status || 'pending'}`
            }))),
            actionField('name', 'Menu item name', { required: true }),
            actionField('category', 'Category', { required: true }),
            ugxActionField('price', 'Price (UGX)'),
            actionField('addons', 'Modifiers / add-ons (name=price; …)', { placeholder: 'Rice=0; Matooke=1,000' }),
            actionField('image', 'Photo URL', { type: 'url', autocomplete: 'url' }),
            actionField('photo', 'Dish photo', {
                type: 'file',
                accept: 'image/jpeg,image/png,image/webp',
                help: 'Center-cropped to 4:3 and resized to 1080 px max for low-data uploads.'
            }),
            actionField('description', 'Description', { type: 'textarea' })
        ],
        adminCategory: [
            actionField('name', 'Category name', { required: true }),
            selectActionField('kind', 'Category level', [
                { value: 'business', label: 'Home store category' },
                { value: 'cuisine', label: 'Menu / cuisine category' },
                { value: 'special', label: 'Special discovery section' }
            ]),
            actionField('image', 'Image URL or asset path', { required: true }),
            actionField('vendorTypes', 'Business types (comma-separated)', { placeholder: 'Restaurant, Grocery' })
        ],
        adminPromo: [
            actionField('name', 'Promo code or title', { required: true }),
            selectActionField('type', 'Promotion type', [{ value: 'discount', label: 'Promo code' }, { value: 'banner', label: 'Home banner' }, { value: 'push', label: 'Push alert' }]),
            actionField('discount', 'Discount (%)', { type: 'number', min: 0, max: 100, step: 1 }),
            actionField('imageUrl', 'Banner image URL (HTTPS)'),
            actionField('link', 'HTTPS destination link'),
            actionField('message', 'Message', { type: 'textarea', required: true }),
            actionField('expiry', 'Expiry date', { type: 'date' })
        ],
        adminPayout: [
            actionField('recipient', 'Recipient', { required: true }),
            ugxActionField('amount', 'Payout amount (UGX)'),
            selectActionField('method', 'Payout method', [{ value: 'momo', label: 'Mobile Money' }, { value: 'bank', label: 'Bank transfer' }]),
            actionField('reference', 'Payment reference', { required: true }),
            actionField('note', 'Note')
        ],
        adminCategoryBulk: [
            actionField('file', 'Menu CSV file', { type: 'file', accept: 'text/csv,.csv', required: true, help: 'Columns: name, category, whole UGX price, store name, description.' })
        ],
        merchantWalkIn: [
            actionField('customerName', 'Customer name', { required: true }),
            actionField('phone', 'Customer phone', { type: 'tel', required: true }),
            selectActionField('fulfillment', 'Fulfilment', [{ value: 'dine-in', label: 'Dine-in' }, { value: 'delivery', label: 'Delivery' }]),
            actionField('address', 'Landmark / delivery address', { required: true }),
            actionField('items', 'Menu items and quantities', {
                type: 'textarea',
                required: true,
                placeholder: 'Chicken biryani x 2; Fresh juice x 1',
                help: 'Use exact approved menu item names, formatted as Dish name x quantity; separate items with semicolons or new lines.'
            }),
            ugxActionField('total', 'Expected total (UGX, optional)', false),
            selectActionField('payment', 'Payment', [{ value: 'cash_on_delivery', label: 'Cash' }, { value: 'momo', label: 'Mobile Money' }])
        ],
        merchantCategory: [actionField('name', 'Category name', { required: true })],
        merchantDish: [
            actionField('name', 'Dish name', { required: true }),
            actionField('category', 'Category', { required: true }),
            ugxActionField('price', 'Price (UGX)'),
            actionField('addons', 'Add-on groups (name=price; …)'),
            actionField('photo', 'Dish photo', {
                type: 'file',
                accept: 'image/jpeg,image/png,image/webp',
                help: 'Center-cropped to 4:3 and resized to 1080 px max for low-data uploads.'
            }),
            actionField('image', 'Photo URL', { type: 'url' }),
            actionField('description', 'Description', { type: 'textarea' })
        ],
        merchantPayout: [
            ugxActionField('amount', 'Requested amount (UGX)'),
            selectActionField('method', 'Payout method', [{ value: 'momo', label: 'Mobile Money' }, { value: 'bank', label: 'Bank transfer' }]),
            actionField('account', 'MoMo number / bank account', { required: true }),
            actionField('accountName', 'Registered account name', { required: true })
        ],
        merchantHours: [
            actionField('date', 'Date', { type: 'date', required: true }),
            actionField('open', 'Opening time', { type: 'time' }),
            actionField('close', 'Closing time', { type: 'time' }),
            actionField('closed', 'Closed for holiday / special closure', { type: 'checkbox' }),
            actionField('note', 'Reason / note')
        ],
        merchantOffer: [
            actionField('name', 'Offer title', { required: true }),
            actionField('discount', 'Discount (%)', { type: 'number', min: 1, max: 100, step: 1 }),
            ugxActionField('minimumSpend', 'Minimum spend (UGX)', false),
            actionField('details', 'Offer details', { type: 'textarea', required: true })
        ],
        riderIssue: [
            selectActionField('issue', 'Issue type', [
                { value: 'customer-unreachable', label: 'Customer unreachable' },
                { value: 'bike-issue', label: 'Bike issue' },
                { value: 'store-delay', label: 'Store delay' },
                { value: 'sos', label: 'SOS / safety issue' }
            ]),
            actionField('orderId', 'Order ID (if applicable)'),
            actionField('details', 'What happened?', { type: 'textarea', required: true })
        ],
        riderWallet: [
            selectActionField('requestType', 'Request type', [{ value: 'withdrawal', label: 'Request MoMo withdrawal' }, { value: 'settle-cod', label: 'Submit COD settlement' }]),
            selectActionField('method', 'Payout / settlement method', [{ value: 'momo', label: 'Mobile Money' }, { value: 'bank', label: 'Bank transfer' }]),
            ugxActionField('amount', 'Amount (UGX)'),
            actionField('orderId', 'Delivered COD order ID', { placeholder: 'Required for COD settlement' }),
            actionField('transactionId', 'Settlement transaction / reference', { placeholder: 'Required for COD settlement' }),
            actionField('phone', 'MoMo phone number', { type: 'tel' }),
            actionField('account', 'Bank account number'),
            actionField('accountName', 'Registered account name')
        ],
        riderKyc: [
            selectActionField('documentType', 'Document type', [
                { value: 'nin', label: 'National ID (NIN)' },
                { value: 'permit', label: 'Class A riding permit' },
                { value: 'selfie', label: 'Live selfie' }
            ]),
            actionField('expiry', 'Permit expiry date', { type: 'date' }),
            actionField('document', 'Photo', { type: 'file', accept: 'image/jpeg,image/png,image/webp', required: true })
        ],
        adminStaff: [
            actionField('displayName', 'Full name', { required: true }),
            actionField('email', 'Work email', { type: 'email', required: true }),
            actionField('phoneNumber', 'Phone', { type: 'tel' }),
            selectActionField('role', 'Staff role', [{ value: 'admin', label: 'Admin' }, { value: 'merchant', label: 'Merchant' }, { value: 'rider', label: 'Rider' }]),
            actionField('merchantId', 'Merchant ID (required for merchant role)')
        ],
        deliveryZone: [
            actionField('name', 'Zone name', { required: true }),
            actionField('region', 'Region', { required: true }),
            actionField('district', 'District', { required: true }),
            ugxActionField('baseFee', 'Base delivery fee (UGX)'),
            ugxActionField('perKmFee', 'Per-km fee (UGX)')
        ]
    };
    if (action === 'deliveryLocation') {
        const parentType = {
            district: ['region'],
            town: ['district'],
            city: ['district'],
            landmark: ['town', 'city']
        }[context.type] || [];
        const parents = adminDeliveryLocationNodes.filter(node => parentType.includes(node.type) && node.active);
        return [
            actionField('name', `${context.label || 'Location'} name`, { required: true, maxLength: 100 }),
            ...(parentType.length ? [selectActionField('parentId', 'Parent location', [
                { value: '', label: 'Select a parent' },
                ...parents.map(node => ({ value: node.id, label: `${node.name} (${node.type})` }))
            ])] : [])
        ];
    }
    const fields = common[action] || [];
    if (action === 'adminPromo' && context.type) {
        const typeField = fields.find(field => field.name === 'type');
        if (typeField) typeField.defaultValue = context.type;
    }
    return fields;
}

function renderAdminPromotionRecords(activeType = 'discount') {
    const body = document.getElementById('adminPromotionTableBody');
    if (!body) return;
    const selected = adminPromotionRecords.filter(record => record.type === activeType);
    body.innerHTML = selected.length ? selected.map(record => `
      <tr>
        <td>${escapeHtml(record.name || '—')}</td>
        <td>${escapeHtml(record.type || '—')}</td>
        <td>${Number(record.discount) ? `${escapeHtml(record.discount)}%` : '—'}</td>
        <td>${escapeHtml(record.message || record.imageUrl || '')}<small class="admin-table-area">${escapeHtml(record.notificationStatus || record.status || '')}</small></td>
        <td>${escapeHtml(record.expiry || '—')}</td>
      </tr>`).join('') : `<tr><td colspan="5" class="empty-state">No ${activeType === 'discount' ? 'promo codes' : activeType === 'banner' ? 'home banners' : 'push alerts'} are saved yet.</td></tr>`;
}

async function refreshAdminPromotions() {
    const body = document.getElementById('adminPromotionTableBody');
    if (body) body.innerHTML = '<tr><td colspan="5" class="empty-state">Loading campaigns from Firebase…</td></tr>';
    try {
        const { listAdminPromotions } = await import('./modules/customer-auth.js');
        const result = await listAdminPromotions();
        adminPromotionRecords = Array.isArray(result.promotions) ? result.promotions : [];
        renderAdminPromotionRecords(document.querySelector('[data-promotion-tab].active')?.dataset.promotionTab || 'discount');
        return true;
    } catch (error) {
        console.error('Unable to load cloud marketing campaigns.', error);
        if (body) body.innerHTML = `<tr><td colspan="5" class="empty-state">${escapeHtml(error.message || 'Campaigns could not be loaded.')}</td></tr>`;
        return false;
    }
}

function renderAdminCloudCustomers() {
    const body = document.getElementById('adminCloudCustomerRows');
    if (!body) return;
    body.innerHTML = adminCloudCustomers.length ? adminCloudCustomers.map(customer => `
      <tr>
        <td><strong>${escapeHtml(customer.name)}</strong></td>
        <td>${escapeHtml(customer.phone)}</td>
        <td>${escapeHtml(customer.email || '—')}</td>
        <td>${escapeHtml(customer.address)}</td>
        <td>${formatMerchantCurrency(customer.walletCreditRecorded || 0)} <small class="admin-table-area">${customer.walletCreditSpendable ? 'Spendable' : 'Recorded, not spendable'}</small></td>
      </tr>`).join('') : '<tr><td colspan="5" class="empty-state">No cloud customer records found.</td></tr>';
}

async function refreshAdminCloudCustomers() {
    const body = document.getElementById('adminCloudCustomerRows');
    if (body) body.innerHTML = '<tr><td colspan="5" class="empty-state">Loading customer records from Firebase…</td></tr>';
    try {
        const { listAdminCustomerRecords } = await import('./modules/customer-auth.js');
        const result = await listAdminCustomerRecords();
        adminCloudCustomers = Array.isArray(result.customers) ? result.customers : [];
        renderAdminCloudCustomers();
        return true;
    } catch (error) {
        console.error('Unable to load customer records from Firebase.', error);
        if (body) body.innerHTML = `<tr><td colspan="5" class="empty-state">${escapeHtml(error.message || 'Cloud customers could not be loaded.')}</td></tr>`;
        return false;
    }
}

function renderAdminCloudRiders() {
    const body = document.getElementById('adminCloudRiderRows');
    if (!body) return;
    const count = document.getElementById('adminRiderCount');
    if (count) count.textContent = `${adminOperationalRiders.length} cloud rider${adminOperationalRiders.length === 1 ? '' : 's'}`;
    body.innerHTML = adminOperationalRiders.length ? adminOperationalRiders.map(rider => {
        const documents = rider.kycDocuments || {};
        const hasRequiredDocuments = Boolean(documents.nin?.storagePath && documents.permit?.storagePath &&
            documents.permit.expiry && Date.parse(`${documents.permit.expiry}T23:59:59Z`) >= Date.now());
        const status = rider.verificationStatus || 'pending';
        const docs = `NIN ${documents.nin?.storagePath ? 'uploaded' : 'missing'} · Permit ${documents.permit?.expiry ? `expires ${documents.permit.expiry}` : 'missing'}`;
        return `<tr>
          <td><strong>${escapeHtml(rider.name || '—')}</strong><small class="admin-table-area">${escapeHtml(rider.uid)}</small></td>
          <td>${escapeHtml(rider.phoneNumber || '—')}<small class="admin-table-area">${escapeHtml(rider.email || '')}</small></td>
          <td>${escapeHtml(rider.vehicle || '—')}<small class="admin-table-area">${escapeHtml(rider.numberPlate || 'No plate')}</small></td>
          <td>${escapeHtml(rider.serviceArea || '—')}<small class="admin-table-area">COD float ${formatMerchantCurrency(rider.cashFloatLimit || 0)}</small></td>
          <td>${escapeHtml(docs)}<small class="admin-table-area">${escapeHtml(status)}</small></td>
          <td><button class="mini-btn" type="button" data-cloud-rider-edit="${escapeHtml(rider.uid)}">Edit</button> ${status === 'pending' ? `<button class="mini-btn" type="button" data-cloud-rider-review="verify" data-rider-uid="${escapeHtml(rider.uid)}" title="${hasRequiredDocuments ? 'Verify this rider' : 'NIN or current Class A permit is missing; clicking will show the required documents'}">Verify</button> <button class="mini-btn danger" type="button" data-cloud-rider-review="reject" data-rider-uid="${escapeHtml(rider.uid)}">Reject</button>` : escapeHtml(rider.dispatchEligible ? 'Eligible' : 'Not eligible')}</td>
        </tr>`;
    }).join('') : '<tr><td colspan="6" class="empty-state">No cloud rider accounts found.</td></tr>';
}

async function refreshAdminCloudRiders() {
    const body = document.getElementById('adminCloudRiderRows');
    if (body) body.innerHTML = '<tr><td colspan="6" class="empty-state">Loading rider accounts from Firebase…</td></tr>';
    try {
        const { listAdminOperationalRiders } = await import('./modules/customer-auth.js');
        adminOperationalRiders = await listAdminOperationalRiders();
        renderAdminCloudRiders();
        return true;
    } catch (error) {
        console.error('Unable to load operational riders from Firebase.', error);
        if (body) body.innerHTML = `<tr><td colspan="6" class="empty-state">${escapeHtml(error.message || 'Cloud rider accounts could not be loaded.')}</td></tr>`;
        return false;
    }
}

function bindAdminCloudRiderReviews() {
    const body = document.getElementById('adminCloudRiderRows');
    if (!body || body.dataset.bound === 'true') return;
    body.dataset.bound = 'true';
    body.addEventListener('click', event => {
        const editButton = event.target.closest('[data-cloud-rider-edit]');
        if (editButton) {
            const rider = adminOperationalRiders.find(record => record.uid === editButton.dataset.cloudRiderEdit);
            if (!rider) return;
            openFormModal({
                title: `Edit ${rider.name || 'rider'}`,
                description: 'Update the server rider account and dispatch profile.',
                submitLabel: 'Save rider changes',
                fields: [
                    actionField('displayName', 'Full name', { required: true, defaultValue: rider.name || '' }),
                    actionField('email', 'Rider sign-in email', { type: 'email', required: true, defaultValue: rider.email || '' }),
                    actionField('phoneNumber', 'Phone', { type: 'tel', required: true, defaultValue: rider.phoneNumber || '' }),
                    actionField('vehicle', 'Vehicle type', {
                        type: 'select', required: true, defaultValue: rider.vehicle || 'Motorcycle',
                        options: [
                            { value: 'Motorcycle', label: 'Boda-Boda' },
                            { value: 'Car', label: 'Car' },
                            { value: 'Bicycle', label: 'Bicycle' }
                        ]
                    }),
                    actionField('numberPlate', 'Number plate', { defaultValue: rider.numberPlate || '' }),
                    actionField('serviceArea', 'Service area', { required: true, defaultValue: rider.serviceArea || '' }),
                    actionField('cashFloatLimit', 'COD cash float limit (UGX)', {
                        type: 'number', min: 0, max: 100000000, step: 1, required: true,
                        defaultValue: Number(rider.cashFloatLimit || 0)
                    })
                ],
                onSave: async values => {
                    const api = await import('./modules/customer-auth.js');
                    await api.updateOperationalRider({
                        riderUid: rider.uid,
                        displayName: values.displayName,
                        email: values.email,
                        phoneNumber: values.phoneNumber,
                        vehicle: values.vehicle,
                        numberPlate: values.numberPlate,
                        serviceArea: values.serviceArea,
                        cashFloatLimit: Number(values.cashFloatLimit)
                    });
                    await refreshAdminCloudRiders();
                    showToast('Rider account and dispatch profile updated.');
                    return true;
                }
            });
            return;
        }
        const button = event.target.closest('[data-cloud-rider-review]');
        if (!button || button.disabled) return;
        const riderUid = button.dataset.riderUid;
        const decision = button.dataset.cloudRiderReview;
        void (async () => {
            await (await import('./modules/customer-auth.js')).reviewOperationalRider(riderUid, decision);
            await refreshAdminCloudRiders();
            showToast(decision === 'verify' ? 'Rider verified and enabled for dispatch.' : 'Rider verification rejected.');
        })().catch(error => {
            console.error('Unable to review rider verification.', error);
            showToast(error.message || 'Rider verification could not be updated.');
        });
    });
}

async function refreshMerchantSpecialHours() {
    const body = document.getElementById('merchantSpecialHoursRows');
    if (body) body.innerHTML = '<tr><td colspan="3">Loading special hours from Firebase…</td></tr>';
    try {
        const { listMerchantSpecialHours } = await import('./modules/customer-auth.js');
        const result = await listMerchantSpecialHours();
        merchantSpecialHours = Array.isArray(result.hours) ? result.hours : [];
        if (body) body.innerHTML = merchantSpecialHours.length ? merchantSpecialHours.map(hours => `
          <tr><td>${escapeHtml(hours.date)}</td><td>${hours.closed ? 'Closed' : `${escapeHtml(hours.open)}–${escapeHtml(hours.close)}`}</td><td>${escapeHtml(hours.note || '')}</td></tr>
        `).join('') : '<tr><td colspan="3">No special hours are saved in Firebase.</td></tr>';
        return true;
    } catch (error) {
        console.error('Unable to load merchant special hours.', error);
        if (body) body.innerHTML = `<tr><td colspan="3">${escapeHtml(error.message || 'Special hours could not be loaded.')}</td></tr>`;
        return false;
    }
}

async function refreshMerchantStoreOffers() {
    const body = document.getElementById('merchantStoreOfferRows');
    if (body) body.innerHTML = '<tr><td colspan="4">Loading store offers from Firebase…</td></tr>';
    try {
        const { listMerchantOffers } = await import('./modules/customer-auth.js');
        const result = await listMerchantOffers();
        merchantStoreOffers = Array.isArray(result.offers) ? result.offers : [];
        if (body) body.innerHTML = merchantStoreOffers.length ? merchantStoreOffers.map(offer => `
          <tr><td><strong>${escapeHtml(offer.name)}</strong><small>${escapeHtml(offer.details)}</small></td><td>${escapeHtml(offer.discount)}%</td><td>${formatMerchantCurrency(offer.minimumSpend || 0)}</td><td>${escapeHtml(offer.status)}</td></tr>
        `).join('') : '<tr><td colspan="4">No store offers are saved in Firebase.</td></tr>';
        return true;
    } catch (error) {
        console.error('Unable to load merchant store offers.', error);
        if (body) body.innerHTML = `<tr><td colspan="4">${escapeHtml(error.message || 'Store offers could not be loaded.')}</td></tr>`;
        return false;
    }
}

function saveLocalActionCollection(key, record, container, actionTitle) {
    const current = JSON.parse(localStorage.getItem(key) || '[]');
    if (!Array.isArray(current)) throw new Error('Saved records have an invalid format.');
    localStorage.setItem(key, JSON.stringify([...current, record]));
    saveSectionActionRecord(container, key, actionTitle, record);
}

async function uploadRiderKycDocument(values) {
    const file = values.document;
    if (!(file instanceof Blob) || !file.size) throw new Error('Choose a document photo to upload.');
    const image = await prepareImageForUpload(file);
    const [{ getCurrentOrderCustomer, getCurrentAppRole }, { getFirebaseApp, firebaseSdkUrl }] =
        await Promise.all([import('./modules/customer-auth.js'), import('./modules/firebase.js')]);
    const user = await getCurrentOrderCustomer();
    if (!user || await getCurrentAppRole(user) !== 'rider') {
        throw new Error('Sign in with a verified rider account before uploading KYC documents.');
    }
    const [app, storageSdk] = await Promise.all([
        getFirebaseApp(),
        import(`${firebaseSdkUrl}/firebase-storage.js`)
    ]);
    const storage = storageSdk.getStorage(app);
    const extension = image.type === 'image/png' ? 'png' : image.type === 'image/webp' ? 'webp' : 'jpg';
    const path = `rider-kyc/${user.uid}/${values.documentType}-${Date.now()}.${extension}`;
    await storageSdk.uploadBytes(storageSdk.ref(storage, path), image, {
        contentType: image.type,
        customMetadata: { documentType: values.documentType }
    });
    const { recordRiderKycDocument } = await import('./modules/customer-auth.js');
    const record = await recordRiderKycDocument({
        documentType: values.documentType,
        expiry: values.expiry || '',
        storagePath: path
    });
    return { ...values, document: undefined, storagePath: path, ...record };
}

async function uploadAdminRiderKycDocument(riderUid, documentType, file, expiry) {
    if (!(file instanceof Blob) || !file.size) return null;
    const image = await prepareImageForUpload(file, {
        forceResize: true,
        maxDimension: 1600,
        targetBytes: 500_000
    });
    const dataUrl = await readImageAsDataUrl(image);
    return (await import('./modules/customer-auth.js')).uploadAdminRiderKycDocument({
        riderUid,
        documentType,
        expiry,
        dataUrl
    });
}

function parseManualOrderItems(value) {
    const lines = String(value || '').split(/[;\r\n]+/).map(line => line.trim()).filter(Boolean);
    if (!lines.length || lines.length > 30) {
        throw new Error('Enter between 1 and 30 menu item lines.');
    }
    return lines.map((line, index) => {
        const match = line.match(/^(.+?)\s+x\s*(\d+)$/i);
        const quantity = Number(match?.[2]);
        if (!match || !match[1].trim() || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 30) {
            throw new Error(`Menu item line ${index + 1} must be formatted as Dish name x quantity.`);
        }
        return { name: match[1].trim(), quantity };
    });
}

async function saveToolbarAction(action, values, container, recordKey, title, context = {}) {
    const trimmed = Object.fromEntries(Object.entries(values).map(([key, value]) =>
        [key, typeof value === 'string' ? value.trim() : value]
    ));
    if (action === 'adminStore') {
        const products = [];
        const template = globalMenuItems.find(item => item.id === trimmed.menuTemplateId);
        const customPrice = Number(trimmed.menuStorePrice);
        if (template) {
            const price = Number.isSafeInteger(customPrice) && customPrice > 0
                ? customPrice
                : (Number.isSafeInteger(template.suggestedPrice) ? template.suggestedPrice : 0);
            if (!price) throw new Error('Enter a store price for the selected menu item.');
            products.push({
                name: template.name,
                category: template.category,
                price,
                description: template.description || '',
                image: template.image || '',
                emoji: template.emoji || '',
                addons: Array.isArray(template.addons) ? template.addons : []
            });
        }
        let storePhotoDataUrl = '';
        if (values.storePhoto instanceof Blob && values.storePhoto.size) {
            const prepared = await prepareImageForUpload(values.storePhoto, {
                forceResize: true,
                aspectRatio: 16 / 9,
                maxDimension: 1600,
                targetBytes: 900_000
            });
            storePhotoDataUrl = await readImageAsDataUrl(prepared);
        }
        const result = await (await import('./modules/customer-auth.js')).saveMerchantCatalog({
            name: trimmed.name,
            phone: trimmed.phone,
            category: trimmed.category,
            address: trimmed.address,
            landmark: adminDeliveryLocationNodes.find(node => node.id === trimmed.landmarkId)?.name || '',
            regionId: trimmed.regionId,
            districtId: trimmed.districtId,
            townId: trimmed.townId,
            landmarkId: trimmed.landmarkId,
            managementMode: trimmed.managementMode,
            commissionPercent: Number(trimmed.commissionPercent),
            deliveryFee: Number(trimmed.deliveryFee),
            minimumOrder: Number(trimmed.minimumOrder),
            payoutMethod: trimmed.payoutMethod || '',
            payoutPhone: trimmed.payoutPhone || '',
            payoutAccountName: trimmed.payoutAccountName || '',
            bankName: trimmed.bankName || '',
            bankAccount: trimmed.bankAccount || '',
            profilePhotoDataUrl: storePhotoDataUrl,
            coverPhotoDataUrl: storePhotoDataUrl,
            initialMenuTemplateId: trimmed.menuTemplateId || '',
            initialMenuStorePrice: trimmed.menuStorePrice ? Number(trimmed.menuStorePrice) : 0,
            products
        });
        await refreshAdminVendors();
        saveSectionActionRecord(container, recordKey, `Restaurant saved · ${result.merchantId}`, trimmed);
        showToast('Restaurant saved to the pending Firebase catalog.');
        activateAdminSection('merchants');
        return true;
    }
    if (action === 'adminActivateMerchant') {
        await (await import('./modules/customer-auth.js')).activateMerchantOrdering(trimmed.merchantId);
        await refreshAdminVendors();
        saveSectionActionRecord(container, recordKey, `Ordering activated · ${trimmed.merchantId}`, trimmed);
        showToast('Store ordering activation completed.');
        return true;
    }
    if (action === 'adminManualOrder' || action === 'merchantWalkIn') {
        const requestId = context.requestId;
        if (!requestId) throw new Error('This form could not be assigned a safe request ID. Close it and try again.');
        const expectedTotal = trimmed.total === '' || trimmed.total === undefined
            ? undefined
            : Number(trimmed.total);
        if (expectedTotal !== undefined &&
            (!Number.isSafeInteger(expectedTotal) || expectedTotal < 0)) {
            throw new Error('Enter an expected total as a whole UGX amount.');
        }
        const { createStaffManualOrder } = await import('./modules/customer-auth.js');
        const result = await createStaffManualOrder({
            ...(action === 'adminManualOrder' ? { merchantId: trimmed.merchantId } : {}),
            requestId,
            customerName: trimmed.customerName,
            phone: trimmed.phone,
            fulfillment: trimmed.fulfillment,
            address: trimmed.address,
            items: parseManualOrderItems(trimmed.items),
            payment: trimmed.payment === 'cod' ? 'cash_on_delivery' : trimmed.payment,
            ...(expectedTotal === undefined ? {} : { expectedTotal })
        });
        if (action === 'adminManualOrder') await refreshAdminLiveOperations();
        else await refreshMerchantLiveOrders();
        showToast(`Order ${result.id} created · ${formatMerchantCurrency(result.total)}.`);
        return true;
    }
    if (action === 'adminPromo') {
        const result = await (await import('./modules/customer-auth.js')).saveAdminPromotion({
            requestId: context.requestId,
            name: trimmed.name,
            type: trimmed.type,
            discount: trimmed.discount === '' ? 0 : Number(trimmed.discount),
            imageUrl: trimmed.imageUrl || '',
            link: trimmed.link || '',
            message: trimmed.message,
            expiry: trimmed.expiry || ''
        });
        const refreshed = await refreshAdminPromotions();
        showToast(trimmed.type === 'push'
            ? result.notificationStatus === 'sent'
                ? 'Push alert sent to opted-in marketing subscribers and saved to Firebase.'
                : 'Push alert saved, but Firebase could not deliver it. Check campaign status.'
            : refreshed ? 'Promotion saved to Firebase.' : 'Promotion saved, but the campaign list could not be refreshed.');
        return true;
    }
    if (action === 'adminCustomer') {
        const result = await (await import('./modules/customer-auth.js')).saveAdminCustomerRecord({
            requestId: context.requestId,
            name: trimmed.name,
            phone: trimmed.phone,
            email: trimmed.email || '',
            address: trimmed.address,
            walletCredit: trimmed.walletCredit === '' ? 0 : Number(trimmed.walletCredit)
        });
        await refreshAdminCloudCustomers();
        showToast(result.repeated
            ? 'This customer record was already saved in Firebase.'
            : Number(trimmed.walletCredit) > 0
                ? 'Customer saved to Firebase. Wallet credit is recorded but not spendable until wallet checkout is enabled.'
                : 'Customer saved to Firebase.');
        return true;
    }
    if (action === 'adminRider') {
        const account = await (await import('./modules/customer-auth.js')).createStaffAccount({
            displayName: trimmed.name,
            email: trimmed.email,
            phoneNumber: trimmed.phone,
            role: 'rider',
            riderOnboarding: true,
            vehicle: trimmed.vehicle,
            numberPlate: trimmed.plate || '',
            serviceArea: trimmed.area,
            cashFloatLimit: Number(trimmed.cashFloatLimit)
        });
        if (values.ninPhoto instanceof Blob && values.ninPhoto.size) {
            await uploadAdminRiderKycDocument(account.uid, 'nin', values.ninPhoto, '');
        }
        if (values.permitPhoto instanceof Blob && values.permitPhoto.size) {
            await uploadAdminRiderKycDocument(account.uid, 'permit', values.permitPhoto, trimmed.permitExpiry || '');
        }
        await refreshAdminCloudRiders();
        showToast('Rider account and profile saved to Firebase. Dispatch stays disabled until NIN and current permit are verified.');
        return true;
    }
    if (action === 'merchantHours') {
        await (await import('./modules/customer-auth.js')).saveMerchantSpecialHours({
            date: trimmed.date,
            open: trimmed.open || '',
            close: trimmed.close || '',
            closed: trimmed.closed === true,
            note: trimmed.note || ''
        });
        await refreshMerchantSpecialHours();
        showToast('Special hours saved to Firebase.');
        return true;
    }
    if (action === 'merchantOffer') {
        await (await import('./modules/customer-auth.js')).saveMerchantOffer({
            requestId: context.requestId,
            name: trimmed.name,
            discount: Number(trimmed.discount),
            minimumSpend: trimmed.minimumSpend === '' ? 0 : Number(trimmed.minimumSpend),
            details: trimmed.details
        });
        await refreshMerchantStoreOffers();
        showToast('Store offer saved to Firebase. It is not applied at customer checkout until redemption rules are enabled.');
        return true;
    }
    if (action === 'merchantPayout' || action === 'riderWallet') {
        const amount = Number(trimmed.amount);
        if (!Number.isSafeInteger(amount) || amount < 1) {
            throw new Error('Enter a whole UGX amount greater than zero.');
        }
        const requestId = context.requestId;
        if (!requestId) throw new Error('This form could not be assigned a safe request ID. Close it and try again.');
        const requestType = action === 'merchantPayout'
            ? 'payout'
            : trimmed.requestType === 'settle-cod' ? 'cod-settlement' : 'withdrawal';
        const result = await (await import('./modules/customer-auth.js')).createStaffPayoutRequest({
            requestId,
            requestType,
            amount,
            method: trimmed.method,
            account: trimmed.account || '',
            accountName: trimmed.accountName || '',
            phone: trimmed.phone || '',
            orderId: trimmed.orderId || '',
            transactionId: trimmed.transactionId || ''
        });
        showToast(result.repeated
            ? 'This payout request was already received by Admin.'
            : 'Payout request sent to Admin for manual review; no transfer has been initiated.');
        return true;
    }
    if (action === 'adminPayout') {
        const amount = Number(trimmed.amount);
        if (!Number.isSafeInteger(amount) || amount < 1) {
            throw new Error('Enter a whole UGX payout amount greater than zero.');
        }
        const { recordAdminManualPayout } = await import('./modules/customer-auth.js');
        const result = await recordAdminManualPayout({
            requestId: context.requestId,
            recipient: trimmed.recipient,
            amount,
            method: trimmed.method,
            reference: trimmed.reference,
            note: trimmed.note || ''
        });
        const refreshed = await loadAdminStaffPayoutRequests();
        showToast(refreshed
            ? result.repeated ? 'This manual payout record was already saved to Firebase.' : 'Manual payout record saved to Firebase.'
            : 'Manual payout was saved to Firebase, but the list could not be refreshed.');
        return true;
    }
    if (action === 'adminCategory') {
        const category = {
            name: trimmed.name,
            kind: trimmed.kind || 'cuisine',
            image: trimmed.image,
            vendorTypes: trimmed.vendorTypes.split(',').map(value => value.trim()).filter(Boolean),
            active: true
        };
        await (await import('./modules/customer-auth.js')).saveCategory(category);
        await loadAdminCategoryDirectory(true);
        await loadCustomerCategories(true);
        saveSectionActionRecord(container, recordKey, 'Category saved to Firebase', category);
        showToast('Category added to the cloud catalog.');
        return true;
    }
    if (action === 'deliveryLocation') {
        const type = container.dataset.section.replace(/^location/, '').replace(/s$/, '').toLowerCase();
        const normalizedType = type === 'cities' ? 'city' : type === 'towns' ? 'town' : type;
        await (await import('./modules/customer-auth.js')).saveDeliveryLocation({
            type: normalizedType,
            name: trimmed.name,
            parentId: trimmed.parentId || '',
            active: true
        });
        await loadAdminDeliveryLocationDirectory(true);
        await loadCustomerDeliveryLocationDirectory(true);
        saveSectionActionRecord(container, recordKey, 'Delivery location saved to Firebase', trimmed);
        showToast('Delivery location added to the cloud directory.');
        return true;
    }
    if (action === 'adminProduct' || action === 'merchantDish') {
        let image = trimmed.image || '';
        let photoDataUrl = '';
        const price = Number(trimmed.price);
        if (!Number.isSafeInteger(price) || price < 1) {
            throw new Error('Enter a whole UGX price greater than zero.');
        }
        if (values.photo instanceof Blob && values.photo.size) {
            const compressed = await prepareImageForUpload(values.photo, {
                forceResize: true,
                maxDimension: 1080,
                aspectRatio: 4 / 3,
                targetBytes: 150_000
            });
            photoDataUrl = await readImageAsDataUrl(compressed);
            image = '';
        }
        const addons = String(trimmed.addons || '').split(';').map(value => value.trim()).filter(Boolean).map(value => {
            const separator = value.lastIndexOf('=');
            const name = separator < 0 ? value : value.slice(0, separator).trim();
            const price = separator < 0 ? 0 : Number(value.slice(separator + 1).trim().replace(/,/g, ''));
            if (!name || !Number.isSafeInteger(price) || price < 0) throw new Error('Enter add-ons as name=whole UGX price, separated by semicolons.');
            return { name, price };
        });
        if (action === 'adminProduct') {
            const { saveMerchantMenuItem, listAdminMerchantMenu } =
                await import('./modules/customer-auth.js');
            await saveMerchantMenuItem({
                merchantId: trimmed.merchantId,
                ...(context.itemId ? { itemId: context.itemId } : {}),
                name: trimmed.name,
                category: trimmed.category,
                description: trimmed.description || '',
                price,
                image,
                photoDataUrl,
                addons
            });
            adminVendorProducts = await listAdminMerchantMenu();
            renderAdminProducts();
            showToast('Menu item saved to Firebase.');
        } else {
            const { saveMerchantMenuItem, listMerchantMenu } =
                await import('./modules/customer-auth.js');
            const product = await saveMerchantMenuItem({
                ...(context.itemId ? { itemId: context.itemId } : {}),
                name: trimmed.name,
                category: trimmed.category,
                price,
                addons,
                image,
                photoDataUrl,
                description: trimmed.description || ''
            });
            merchantMenuItems = await listMerchantMenu();
            renderMerchantMenuItems();
            updateMerchantMenuCount();
            renderMerchantKioskProducts();
            updateMerchantAnalytics();
            showToast(product.approvalStatus === 'approved'
                ? 'Dish saved to Firebase.'
                : 'Dish saved to Firebase and sent for admin approval.');
        }
        return true;
    }
    if (action === 'merchantCategory') {
        const categories = JSON.parse(localStorage.getItem('kiryaMerchantCategories') || '[]');
        if (!Array.isArray(categories)) throw new Error('Saved menu categories are invalid.');
        const next = [...new Set([...categories, trimmed.name])];
        await (await import('./modules/customer-auth.js')).saveMerchantMenuCategory(trimmed.name);
        try {
            localStorage.setItem('kiryaMerchantCategories', JSON.stringify(next));
        } catch (error) {
            console.error('Unable to cache the saved menu categories.', error);
        }
        const select = document.getElementById('editItemCategory');
        if (select && ![...select.options].some(option => option.value === trimmed.name)) {
            select.add(new Option(trimmed.name, trimmed.name));
        }
    } else if (action === 'merchantHistoryExport') {
        exportMerchantRecords('ingofood-order-history.csv', dummyPastOrders, [
            ['id', 'Order'], ['date', 'Date'], ['customer', 'Customer'], ['total', 'Total UGX'], ['status', 'Status']
        ]);
        return true;
    } else if (action === 'riderKyc') {
        const uploaded = await uploadRiderKycDocument(values);
        showToast(`${uploaded.documentType.toLocaleUpperCase()} uploaded and saved to Firebase for Admin review.`);
        return true;
    } else if (action === 'riderIssue') {
        const result = await (await import('./modules/customer-auth.js')).reportRiderIncident({
            issue: trimmed.issue,
            details: trimmed.details,
            orderId: trimmed.orderId
        });
        saveSectionActionRecord(container, recordKey, `Incident sent to dispatch · ${result.incidentId}`, trimmed);
        showToast('Incident report sent to dispatch. Push delivery depends on administrator notification subscriptions.');
        return true;
    } else if (action === 'adminStaff') {
        if (trimmed.role === 'merchant' && !trimmed.merchantId) {
            throw new Error('Enter the existing Firestore store ID for a merchant account.');
        }
        const { createStaffAccount } = await import('./modules/customer-auth.js');
        const account = await createStaffAccount({
            displayName: trimmed.displayName,
            email: trimmed.email,
            phoneNumber: trimmed.phoneNumber,
            role: trimmed.role,
            merchantId: trimmed.merchantId
        });
        if (trimmed.role === 'merchant') await refreshAdminVendors();
        saveSectionActionRecord(container, recordKey, `${account.role} staff account created`, { email: account.email });
        showToast('Staff sign-in account created.');
        return true;
    } else if (action === 'adminCategoryBulk') {
        const file = values.file;
        if (!(file instanceof Blob) || !file.size) throw new Error('Choose a CSV file.');
        const text = await file.text();
        const rows = text.split(/\r?\n/).map(row => row.trim()).filter(Boolean);
        if (!rows.length) throw new Error('The CSV file is empty.');
        const imported = [];
        for (const [index, row] of rows.entries()) {
            if (index === 0 && /name.*category.*price/i.test(row)) continue;
            const [name, category, rawPrice, vendorName, description = ''] = row.split(',').map(part => part.trim().replace(/^"|"$/g, ''));
            const price = Number(rawPrice);
            if (!name || !category || !vendorName || !Number.isSafeInteger(price) || price < 1) {
                throw new Error(`CSV row ${index + 1} must contain name, category, whole UGX price, and store name.`);
            }
            imported.push({
                id: `csv-${Date.now()}-${index}`,
                name, category, price, vendorName, description, image: '', active: false, sample: false, source: 'admin'
            });
        }
        if (!imported.length) throw new Error('No menu items were found in the CSV file.');
        if (!saveAdminVendorProducts([...getAdminVendorProducts(), ...imported])) throw new Error('The imported menu items could not be saved.');
        renderAdminProducts();
        saveSectionActionRecord(container, recordKey, `${imported.length} menu item${imported.length === 1 ? '' : 's'} imported`, {});
        showToast(`${imported.length} menu item${imported.length === 1 ? '' : 's'} imported.`);
        return true;
    } else {
        const storageKey = `kiryaSection:${action}`;
        const storedValues = { ...trimmed };
        delete storedValues.file;
        delete storedValues.photo;
        saveLocalActionCollection(storageKey, {
            ...storedValues,
            createdAt: new Date().toISOString()
        }, container, title);
    }

    if (!['merchantCategory', 'merchantWalkIn'].includes(action)) {
        saveSectionActionRecord(container, recordKey, title, trimmed);
    } else {
        saveSectionActionRecord(container, recordKey, title, trimmed);
    }
    showToast(`${title} saved.`);
    return true;
}

function applyStoreMenuCascade(dialog) {
    if (!dialog) return;
    const form = dialog.querySelector('form');
    if (!form) return;
    const categorySelect = form.elements.namedItem('menuCategoryId');
    const itemSelect = form.elements.namedItem('menuTemplateId');
    const priceInput = form.elements.namedItem('menuStorePrice');
    if (!(categorySelect instanceof HTMLSelectElement) || !(itemSelect instanceof HTMLSelectElement)) return;

    const preview = document.createElement('div');
    preview.className = 'store-menu-template-preview';
    preview.textContent = 'Choose a menu item to preview';
    itemSelect.closest('label')?.appendChild(preview);

    const updateItems = () => {
        const category = customerCategories.find(entry =>
            entry.id === categorySelect.value ||
            entry.name === categorySelect.value
        );
        itemSelect.replaceChildren(new Option(category ? 'Choose menu item' : 'Choose menu category first', ''));
        preview.replaceChildren(document.createTextNode(category ? 'Choose a menu item to preview' : 'No menu category selected'));
        if (priceInput) priceInput.value = '';
        if (!category) {
            itemSelect.disabled = true;
            if (priceInput) priceInput.disabled = true;
            return;
        }
        const items = globalMenuItems.filter(item =>
            item.active !== false &&
            (item.categoryId === category.id ||
                item.category === category.name)
        );
        items.forEach(item => {
            const label = `${item.emoji || '🍽️'} ${item.name}${item.suggestedPrice ? ` · UGX ${Number(item.suggestedPrice).toLocaleString('en-UG')}` : ''}`;
            itemSelect.add(new Option(label, item.id));
        });
        itemSelect.disabled = items.length === 0;
        if (priceInput) priceInput.disabled = items.length === 0;
    };

    categorySelect.addEventListener('change', updateItems);
    itemSelect.addEventListener('change', () => {
        const item = globalMenuItems.find(entry => entry.id === itemSelect.value);
        preview.replaceChildren();
        if (!item) {
            preview.textContent = 'Choose a menu item to preview';
            if (priceInput) priceInput.value = '';
            return;
        }
        if (item.image) {
            const image = document.createElement('img');
            image.src = item.image;
            image.alt = item.name;
            preview.appendChild(image);
        } else {
            const emoji = document.createElement('strong');
            emoji.textContent = item.emoji || '🍽️';
            preview.appendChild(emoji);
        }
        const name = document.createElement('span');
        name.textContent = item.name;
        preview.appendChild(name);
        if (priceInput) priceInput.value = item.suggestedPrice ? String(item.suggestedPrice) : '';
    });
    updateItems();
}

function applyStoreLocationCascade(dialog) {
    if (!dialog) return;
    const form = dialog.querySelector('form');
    if (!form) return;
    const region = form.elements.namedItem('regionId');
    const district = form.elements.namedItem('districtId');
    const town = form.elements.namedItem('townId');
    const landmark = form.elements.namedItem('landmarkId');
    if (!(region instanceof HTMLSelectElement) || !(district instanceof HTMLSelectElement) ||
        !(town instanceof HTMLSelectElement) || !(landmark instanceof HTMLSelectElement)) return;

    const setOptions = (select, placeholder, options) => {
        select.replaceChildren(new Option(placeholder, ''));
        options.filter(node => node.active === true).forEach(node =>
            select.add(new Option(node.name, node.id))
        );
    };
    setOptions(region, 'Choose region', adminDeliveryLocationNodes.filter(node => node.type === 'region'));

    if (form.dataset.locationCascadeBound === 'true') return;
    form.dataset.locationCascadeBound = 'true';
    setOptions(district, 'Choose district', []);
    setOptions(town, 'Choose town or city', []);
    setOptions(landmark, 'Choose landmark', []);
    district.disabled = true;
    town.disabled = true;
    landmark.disabled = true;

    region.addEventListener('change', () => {
        district.value = '';
        town.value = '';
        landmark.value = '';
        setOptions(district, 'Choose district',
            adminDeliveryLocationNodes.filter(node => node.type === 'district' && node.parentId === region.value));
        district.disabled = !region.value;
        setOptions(town, 'Choose town or city', []);
        setOptions(landmark, 'Choose landmark', []);
        town.disabled = true;
        landmark.disabled = true;
    });
    district.addEventListener('change', () => {
        town.value = '';
        landmark.value = '';
        setOptions(town, 'Choose town or city',
            adminDeliveryLocationNodes.filter(node =>
                ['town', 'city'].includes(node.type) && node.parentId === district.value));
        town.disabled = !district.value;
        setOptions(landmark, 'Choose landmark', []);
        landmark.disabled = true;
    });
    town.addEventListener('change', () => {
        landmark.value = '';
        setOptions(landmark, 'Choose landmark',
            adminDeliveryLocationNodes.filter(node =>
                node.type === 'landmark' && node.parentId === town.value));
        landmark.disabled = !town.value;
    });
}

function openSectionAction(action, title, container, recordKey, description = '', context = {}) {
    if (action === 'adminPayout') {
        description = 'Record a transfer completed outside the app. This form does not initiate a Mobile Money or bank payment.';
    } else if (action === 'merchantPayout') {
        description = 'Requests are sent to Admin for manual verification and payment. Available balance is not calculated until payout rules are configured; submitting does not initiate a transfer.';
    } else if (action === 'riderWallet') {
        description = 'Withdrawal and COD settlement requests are sent to Admin for review. COD settlement must match a delivered order and its full collected amount; no transfer is initiated.';
    }
    if (['adminManualOrder', 'merchantWalkIn', 'merchantPayout', 'riderWallet', 'adminPayout',
        'adminPromo', 'adminCustomer', 'merchantOffer'].includes(action) &&
        !context.requestId) {
        const requestId = globalThis.crypto?.randomUUID?.();
        if (!requestId) {
            showToast('This browser cannot securely identify the request. Update the browser and try again.');
            return;
        }
        context = { ...context, requestId };
    }
    if (action === 'adminStore' && !adminDeliveryLocationDirectoryLoaded) {
        void loadAdminDeliveryLocationDirectory().catch(error => {
            console.error('Unable to load store onboarding locations.', error);
            showToast(error.message || 'Store locations could not be loaded.');
        });
    }
    if (['adminProduct', 'adminManualOrder', 'adminActivateMerchant'].includes(action) && !adminVendors.length) {
        void refreshAdminVendors().catch(error => {
            console.warn('Unable to refresh stores while opening the form.', error);
        });
    }
    if (action === 'deliveryLocation') {
        if (!adminDeliveryLocationDirectoryLoaded) {
            void loadAdminDeliveryLocationDirectory().catch(error => {
                console.warn('Unable to refresh the delivery location directory.', error);
            });
        }
        const type = container.dataset.section.replace(/^location/, '').replace(/s$/, '').toLowerCase();
        context = { ...context, type: type === 'cities' ? 'city' : type === 'towns' ? 'town' : type, label: title.replace(/ directory$/i, '') };
    }
    let fields = getSectionActionForm(action, context).map(field =>
        context.initialValues && Object.prototype.hasOwnProperty.call(context.initialValues, field.name)
            ? { ...field, defaultValue: context.initialValues[field.name] }
            : field
    );
    if (action === 'adminStore') {
        const identityCount = 10;
        fields = fields.map((field, index) => {
            const step = index < identityCount ? 1 : index < identityCount + 7 ? 2 : 3;
            return { ...field, step };
        });
    }
    if (!fields.length) {
        if (action === 'adminDeliveryRefresh') {
            void renderAdminDeliveries();
            showToast('Delivery records refreshed.');
        } else if (action === 'adminCustomerRefresh') {
            void refreshAdminCloudCustomers().then(loaded => showToast(
                loaded ? 'Customer directory refreshed from Firebase.' : 'Customer records could not be refreshed. Check the table for details.'
            ));
        } else if (action === 'adminRiderRefresh') {
            void refreshAdminCloudRiders().then(loaded => showToast(
                loaded ? 'Rider directory refreshed from Firebase.' : 'Rider accounts could not be refreshed. Check the table for details.'
            ));
        } else if (action === 'adminPromotionRefresh') {
            void refreshAdminPromotions().then(loaded => showToast(
                loaded ? 'Campaigns refreshed from Firebase.' : 'Campaigns could not be refreshed. Check the table for details.'
            ));
        } else if (action === 'adminPayoutRefresh') {
            void loadAdminStaffPayoutRequests().then(loaded => {
                if (loaded) showToast('Payout requests refreshed from Firebase.');
                else showToast('Payout requests could not be refreshed. Check the table for details.');
            });
        } else if (action === 'merchantHoursRefresh') {
            void refreshMerchantSpecialHours().then(loaded => showToast(
                loaded ? 'Special hours refreshed from Firebase.' : 'Special hours could not be refreshed. Check the table for details.'
            ));
        } else if (action === 'merchantOffersRefresh') {
            void refreshMerchantStoreOffers().then(loaded => showToast(
                loaded ? 'Store offers refreshed from Firebase.' : 'Store offers could not be refreshed. Check the table for details.'
            ));
        } else if (action === 'riderTaskRefresh') {
            void refreshRiderOperationalWorkspace();
            showToast('Delivery queue refreshed.');
        }
        return;
    }
    const dialog = openFormModal({
        title,
        description,
        fields,
        variant: action === 'adminStore' ? 'store' : '',
        onSave: values => saveToolbarAction(action, values, container, recordKey, title, context)
    });
    if (action === 'adminStore') {
        applyStoreLocationCascade(dialog);
        applyStoreMenuCascade(dialog);
        void import('./modules/customer-auth.js').then(api => api.listAdminGlobalMenuItems()).then(result => {
            globalMenuItems = Array.isArray(result.items) ? result.items : [];
            applyStoreMenuCascade(dialog);
        }).catch(error => console.warn('Global menu items could not be loaded.', error));
        void loadAdminDeliveryLocationDirectory().then(() => {
            applyStoreLocationCascade(dialog);
        }).catch(error => {
            console.warn('Store location options could not be refreshed.', error);
        });
    }
    if (action === 'adminProduct') {
        void refreshAdminVendors().then(() => {
            const merchantSelect = dialog.querySelector('[name="merchantId"]');
            if (merchantSelect instanceof HTMLSelectElement) {
                const selected = merchantSelect.value;
                merchantSelect.replaceChildren(new Option('Choose store', ''));
                adminVendors.forEach(vendor => merchantSelect.add(
                    new Option(`${vendor.name} · ${vendor.status || 'pending'}`, vendor.id)
                ));
                if ([...merchantSelect.options].some(option => option.value === selected)) {
                    merchantSelect.value = selected;
                }
            }
        }).catch(error => console.warn('Store options could not be refreshed.', error));
    }
    if (action === 'adminActivateMerchant') {
        void refreshAdminVendors().then(() => {
            const merchantSelect = dialog.querySelector('[name="merchantId"]');
            if (merchantSelect instanceof HTMLSelectElement) {
                merchantSelect.replaceChildren(new Option('Choose store', ''));
                adminVendors.forEach(vendor => merchantSelect.add(
                    new Option(`${vendor.name} · ${vendor.status || 'pending'} · ${vendor.ownerLinked ? 'merchant linked' : 'merchant missing'} · ${vendor.activeMenuItems ? 'menu ready' : 'menu missing'} · ${vendor.deliveryFeeConfigured && vendor.minimumOrderConfigured ? 'fees ready' : 'fees missing'} · ${vendor.id}`, vendor.id)
                ));
            }
        }).catch(error => console.warn('Activation store options could not be refreshed.', error));
    }
}

function addSectionToolbar(container, title, recordKey, actions, subtitle = '') {
    if (!container) return;
    const toolbar = renderPageHeaderToolbar(container, {
        title,
        subtitle,
        actions: actions.map(({ action, label, modalTitle = label, variant, description }) => ({
            label,
            variant,
            onClick: event => {
                let contextualTitle = modalTitle;
                let context = {};
                if (action === 'adminPromo') {
                    const type = container.querySelector('[data-promotion-tab].active')?.dataset.promotionTab || 'discount';
                    const labels = { discount: '+ Add Promo Code', banner: '+ Add Home Banner', push: '+ Send Push Alert' };
                    contextualTitle = labels[type];
                    context = { type };
                }
                openSectionAction(action, contextualTitle, container, recordKey, description, context);
            }
        }))
    });
    if (toolbar) renderSectionActionRecords(container, recordKey);
}

function initializeSectionActionToolbars() {
    bindAdminStaffPayoutRequests();
    bindAdminCloudRiderReviews();
    bindAdminSettingsManagement();
    const adminActions = {
        overview: [{ action: 'adminManualOrder', label: '+ Create Manual Order' }],
        orders: [{ action: 'adminManualOrder', label: '+ Add Manual Order' }],
        merchants: [
            { action: 'adminStore', label: '+ Add Restaurant' },
            { action: 'adminActivateMerchant', label: 'Activate Store', variant: 'secondary' }
        ],
        riders: [
            { action: 'adminRider', label: '+ Add Rider' },
            { action: 'adminRiderRefresh', label: 'Refresh Cloud Riders', variant: 'secondary' }
        ],
        products: [
            { action: 'adminCategory', label: '+ Add Category' },
            { action: 'adminProduct', label: '+ Add Menu Item' },
            { action: 'adminCategoryBulk', label: 'Bulk CSV', variant: 'secondary' }
        ],
        users: [
            { action: 'adminCustomer', label: '+ Add Customer' },
            { action: 'adminStaff', label: '+ Add Admin Staff', variant: 'secondary' },
            { action: 'adminCustomerRefresh', label: 'Refresh Cloud Customers', variant: 'secondary' }
        ],
        approvals: [{ action: 'adminDeliveryRefresh', label: 'Refresh Queue' }],
        deliveries: [{ action: 'adminDeliveryRefresh', label: 'Refresh Deliveries' }],
        payouts: [
            { action: 'adminPayout', label: '+ Record Payout' },
            { action: 'adminPayoutRefresh', label: 'Refresh Payout Requests', variant: 'secondary' }
        ],
        promotions: [
            { action: 'adminPromo', label: '+ Add Promo Code' },
            { action: 'adminPromotionRefresh', label: 'Refresh Campaigns', variant: 'secondary' }
        ],
        settings: [
            { action: 'deliveryZone', label: '+ Add Delivery Zone' },
            { action: 'adminStaff', label: '+ Add Admin Staff', variant: 'secondary' }
        ],
        categories: [{ action: 'adminCategory', label: '+ Add Category' }]
    };
    const adminTitles = {
        overview: 'Dashboard', orders: 'Orders', merchants: 'Restaurants / Stores', riders: 'Riders / Fleet',
        products: 'Menu & Catalog', users: 'Customers & Staff', approvals: 'Marketplace approvals',
        deliveries: 'Deliveries', payouts: 'Finance & payouts', promotions: 'Promotions & Marketing', settings: 'Finance & Settings',
        categories: 'Customer categories'
    };
    document.querySelectorAll('#adminScreen .admin-section').forEach(section => {
        const key = section.dataset.section;
        const config = adminActions[key] || (key?.startsWith('location')
            ? [{ action: 'deliveryLocation', label: `+ Add ${key.replace(/^location/, '').replace(/s$/, '')}` }]
            : []);
        if (!config.length) return;
        const target = section.querySelector(':scope > .dashboard-card') ? section : section;
        addSectionToolbar(target, adminTitles[key] || key, `admin-${key}`, config);
    });
    const promotionSection = document.querySelector('#adminScreen [data-section="promotions"]');
    if (promotionSection && promotionSection.dataset.actionTabsBound !== 'true') {
        promotionSection.dataset.actionTabsBound = 'true';
        promotionSection.querySelectorAll('[data-promotion-tab]').forEach(tab => {
            tab.addEventListener('click', () => {
                const type = tab.dataset.promotionTab;
                promotionSection.querySelectorAll('[data-promotion-tab]').forEach(item => {
                    const active = item === tab;
                    item.classList.toggle('active', active);
                    item.setAttribute('aria-selected', String(active));
                });
                const addButton = promotionSection.querySelector('.page-header-action');
                if (addButton) addButton.textContent = {
                    discount: '+ Add Promo Code', banner: '+ Add Home Banner', push: '+ Send Push Alert'
                }[type];
                renderAdminPromotionRecords(type);
            });
        });
        renderAdminPromotionRecords();
    }
    document.querySelectorAll('#adminLocationSections .admin-section').forEach(section => {
        const type = section.dataset.section.replace(/^location/, '').toLowerCase();
        const label = type.replace(/s$/, '');
        addSectionToolbar(section, `${label[0]?.toUpperCase() || ''}${label.slice(1)} directory`, `admin-${type}`, [
            { action: 'deliveryLocation', label: `+ Add ${label}` }
        ]);
    });
    const merchantActions = [
        ['#shopPortalScreen .merchant-record-panel[aria-labelledby="merchantLiveOrdersHeading"]', 'Live Orders', 'merchant-live', [{ action: 'merchantWalkIn', label: '+ Add Walk-in / Phone Order' }]],
        ['#merchantActiveOrdersScreen .generic-content', 'Live Orders', 'merchant-live', [{ action: 'merchantWalkIn', label: '+ Add Walk-in / Phone Order' }]],
        ['#merchantMenuScreen .generic-content', 'Menu & Modifiers', 'merchant-menu', [
            { action: 'merchantCategory', label: '+ Add Category' },
            { action: 'merchantDish', label: '+ Add Dish' }
        ]],
        ['#merchantOrdersScreen .generic-content', 'Order History', 'merchant-history', [{ action: 'merchantHistoryExport', label: '+ Export CSV Report' }]],
        ['#merchantEarningsScreen .generic-content', 'Earnings & Payouts', 'merchant-earnings', [{ action: 'merchantPayout', label: '+ Request MoMo / Bank Payout' }]],
        ['#merchantProfileScreen .generic-content', 'Store & Hours', 'merchant-hours', [
            { action: 'merchantHours', label: '+ Add Special / Holiday Hours' },
            { action: 'merchantHoursRefresh', label: 'Refresh Special Hours', variant: 'secondary' }
        ]],
        ['#merchantReviewsScreen .generic-content', 'Reviews & Offers', 'merchant-reviews', [
            { action: 'merchantOffer', label: '+ Create Store Offer' },
            { action: 'merchantOffersRefresh', label: 'Refresh Offers', variant: 'secondary' }
        ]]
    ];
    merchantActions.forEach(([selector, title, key, actions]) => {
        const target = document.querySelector(selector);
        if (target) addSectionToolbar(target, title, key, actions);
    });
    const riderActions = [
        ['#riderActivePortalView', 'Active Delivery', 'rider-issues', [{ action: 'riderIssue', label: '+ Report Issue / SOS' }]],
        ['#riderTasksPortalView', 'Task Queue & History', 'rider-tasks', [{ action: 'riderTaskRefresh', label: '+ Refresh / Sync Offline Tasks' }]],
        ['#riderWalletPortalView', 'Earnings & Wallet', 'rider-wallet', [{ action: 'riderWallet', label: '+ Request Withdrawal / Settle COD' }]],
        ['#riderProfilePortalView', 'Profile & KYC Documents', 'rider-kyc', [{ action: 'riderKyc', label: '+ Upload KYC Document' }]]
    ];
    riderActions.forEach(([selector, title, key, actions]) => {
        const target = document.querySelector(selector);
        if (target) addSectionToolbar(target, title, key, actions);
    });
}

initializeSectionActionToolbars();
initializeOrderSoundAlerts();
initAdBanner();
