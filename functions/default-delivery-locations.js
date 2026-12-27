import { DELIVERY_LOCATION_TYPES } from './delivery-location-directory.js';

const defaultDeliveryLocations = [
    {
        name: 'Eastern',
        districts: [
            { name: 'Mbale District', places: [{ name: 'Mbale City', landmarks: ['Mbale SS', 'Mbale Central Market', 'Mbale Regional Referral Hospital'] }] },
            { name: 'Jinja District', places: [{ name: 'Jinja City', landmarks: ['Jinja Central Market', 'Jinja Hospital', 'Source of the Nile'] }] },
            { name: 'Soroti District', places: [{ name: 'Soroti City', landmarks: ['Soroti Main Market', 'Soroti Regional Referral Hospital'] }] }
        ]
    },
    {
        name: 'Western',
        districts: [
            { name: 'Mbarara District', places: [{ name: 'Mbarara City', landmarks: ['Mbarara town centre', 'Mbarara Regional Referral Hospital', 'Kakoba'] }] },
            { name: 'Kabarole District', places: [{ name: 'Fort Portal City', landmarks: ['Fort Portal town centre', 'Fort Portal Regional Referral Hospital'] }] },
            { name: 'Kasese District', places: [{ name: 'Kasese Town', landmarks: ['Kasese Main Market', 'Kasese Municipal Stadium'] }] }
        ]
    },
    {
        name: 'Central',
        districts: [
            { name: 'Kampala District', places: [{ name: 'Kampala Central', landmarks: ['Nakasero Market', 'Old Taxi Park', 'Mulago Hospital'] }] },
            { name: 'Wakiso District', places: [{ name: 'Entebbe', landmarks: ['Entebbe town', 'Kitoro Market', 'Entebbe Regional Referral Hospital'] }] },
            { name: 'Masaka District', places: [{ name: 'Masaka City', landmarks: ['Masaka town centre', 'Nyendo Market', 'Masaka Regional Referral Hospital'] }] }
        ]
    },
    {
        name: 'Northern',
        districts: [
            { name: 'Gulu District', places: [{ name: 'Gulu City', landmarks: ['Gulu Main Market', 'Gulu Regional Referral Hospital', 'Layibi'] }] },
            { name: 'Lira District', places: [{ name: 'Lira City', landmarks: ['Lira Main Market', 'Lira Regional Referral Hospital', 'Senior Quarters'] }] },
            { name: 'Arua District', places: [{ name: 'Arua City', landmarks: ['Arua Main Market', 'Arua Regional Referral Hospital'] }] }
        ]
    }
];

function makeLocationId(type, parentId, name) {
    const slug = value => String(value).toLocaleLowerCase().normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return `loc-${slug(type)}-${slug(parentId)}-${slug(name)}`.slice(0, 120);
}

export function buildDefaultDeliveryLocationNodes() {
    const nodes = [];
    defaultDeliveryLocations.forEach(region => {
        const regionId = makeLocationId('region', '', region.name);
        nodes.push({ id: regionId, type: 'region', name: region.name, parentId: '', active: true });
        region.districts.forEach(district => {
            const districtId = makeLocationId('district', regionId, district.name);
            nodes.push({ id: districtId, type: 'district', name: district.name, parentId: regionId, active: true });
            district.places.forEach(place => {
                const type = / city$/i.test(place.name) ? 'city' : 'town';
                if (!DELIVERY_LOCATION_TYPES.includes(type)) throw new Error('Invalid default location type.');
                const placeId = makeLocationId(type, districtId, place.name);
                nodes.push({ id: placeId, type, name: place.name, parentId: districtId, active: true });
                place.landmarks.forEach(landmark => {
                    nodes.push({
                        id: makeLocationId('landmark', placeId, landmark),
                        type: 'landmark',
                        name: landmark,
                        parentId: placeId,
                        active: true
                    });
                });
            });
        });
    });
    return nodes;
}
