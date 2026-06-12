import React, { useState, useEffect, useMemo } from 'react';
import { MapContainer, TileLayer, Marker, Popup, Circle, Polyline, useMap } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import L from 'leaflet';
import { useAppSelector, useAppDispatch } from '../../redux/reduxHooks';
import { useNavigate } from 'react-router-dom';
import { setSelectedDeviceId } from '../../redux/slices/appStateSlice';
import { metersApi } from '../../redux/api/metersApi';
import './Geotag.css';

// Fix for default leaflet marker icons in react
delete (L.Icon.Default.prototype as any)._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: require('leaflet/dist/images/marker-icon-2x.png'),
  iconUrl: require('leaflet/dist/images/marker-icon.png'),
  shadowUrl: require('leaflet/dist/images/marker-shadow.png'),
});

import { useDashboardSettings } from '../../hooks/useDashboardSettings';
import { getToken } from '../../utils/token';

// Types
interface Device {
  id: string;
  name: string;
  lat: number;
  lng: number;
  status: 'online' | 'offline' | 'alert';
  lastUpdated: string;
  type: string;
  mqttSourceId?: number | null;
}

const createCustomIcon = (status: string) => {
  let color = '#10b981'; // online - green
  let pulseClass = '';

  if (status === 'offline') { color = '#6b7280'; }
  if (status === 'alert') { color = '#ef4444'; pulseClass = 'pulse-alert'; }

  return L.divIcon({
    className: 'custom-div-icon',
    html: `<div class="marker-pin ${pulseClass}" style="background-color: ${color};"></div>
           <div class="marker-shadow"></div>`,
    iconSize: [30, 42],
    iconAnchor: [15, 42],
    popupAnchor: [0, -35]
  });
};

function MapController({ center, zoom }: { center: [number, number], zoom: number }) {
  const map = useMap();
  useEffect(() => {
    map.setView(center, zoom, { animate: true });
  }, [center, zoom, map]);
  return null;
}

export default function GeotagPage() {
  const theme = useAppSelector(state => state.appState.theme);
  const { settings } = useDashboardSettings();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  
  const devices = useMemo<Device[]>(() => {
    return (settings.geotags || []).map(t => ({
      id: t.id,
      name: t.label,
      lat: t.lat,
      lng: t.lng,
      status: 'online',
      lastUpdated: new Date().toISOString(),
      type: 'Static Geotag',
      mqttSourceId: t.mqttSourceId
    }));
  }, [settings.geotags]);

  const [searchQuery, setSearchQuery] = useState('');
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [selectedDevice, setSelectedDevice] = useState<Device | null>(null);
  const [mapCenter, setMapCenter] = useState<[number, number]>([19.0760, 72.8777]);
  const [mapZoom, setMapZoom] = useState(11);
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [heatmapMode, setHeatmapMode] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [mqttSources, setMqttSources] = useState<any[]>([]);

  useEffect(() => {
    const fetchMqttSources = async () => {
      try {
        const token = getToken();
        const headers: Record<string, string> = {};
        if (token) headers['token'] = token;
        const res = await fetch('/api/mqtt', { headers });
        if (res.ok) {
          const data = await res.json();
          setMqttSources(data.sources || []);
        }
      } catch (err) {
        console.error('Failed to fetch MQTT sources in GeotagPage', err);
      }
    };
    fetchMqttSources();
  }, []);

  // Stats
  const stats = useMemo(() => {
    const online = devices.filter(d => d.status === 'online').length;
    const offline = devices.filter(d => d.status === 'offline').length;
    const alert = devices.filter(d => d.status === 'alert').length;
    
    return { total: devices.length, online, offline, alert };
  }, [devices]);

  // Filtering
  const filteredDevices = useMemo(() => {
    return devices.filter(d => {
      const matchesSearch = d.name.toLowerCase().includes(searchQuery.toLowerCase()) || d.id.toLowerCase().includes(searchQuery.toLowerCase());
      const matchesStatus = filterStatus === 'all' || d.status === filterStatus;
      return matchesSearch && matchesStatus;
    });
  }, [devices, searchQuery, filterStatus]);

  const handleDeviceClick = (device: Device) => {
    setSelectedDevice(device);
    setMapCenter([device.lat, device.lng]);
    setMapZoom(15);
    if (window.innerWidth < 768) setDrawerOpen(false);
  };

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.getElementById('geotag-container')?.requestFullscreen();
      setIsFullscreen(true);
    } else {
      document.exitFullscreen();
      setIsFullscreen(false);
    }
  };

  // Map Tile Layers based on Theme & Mode
  const tileLayerUrl = heatmapMode 
    ? "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png" // Dark base for heatmap
    : theme === 'dark' 
      ? "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png" // Dark theme
      : "https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png"; // Light theme

  return (
    <div className={`geotag-container ${theme}`} id="geotag-container">
      
      {/* Top Bar / Widgets */}
      <div className="geotag-topbar">
        <div className="widget-card total">
          <span className="material-symbols-rounded icon">devices</span>
          <div className="info">
            <span className="label">Total Active</span>
            <span className="value">{stats.total}</span>
          </div>
        </div>
        <div className="widget-card online">
          <span className="material-symbols-rounded icon">wifi</span>
          <div className="info">
            <span className="label">Online</span>
            <span className="value">{stats.online}</span>
          </div>
        </div>
        <div className="widget-card offline">
          <span className="material-symbols-rounded icon">wifi_off</span>
          <div className="info">
            <span className="label">Offline</span>
            <span className="value">{stats.offline}</span>
          </div>
        </div>
        <div className="widget-card alert">
          <span className="material-symbols-rounded icon">warning</span>
          <div className="info">
            <span className="label">Alerts</span>
            <span className="value">{stats.alert}</span>
          </div>
        </div>
        
        <div className="topbar-actions">
          <button className="icon-btn" onClick={() => setHeatmapMode(!heatmapMode)} title="Toggle Heatmap Mode">
            <span className="material-symbols-rounded">{heatmapMode ? 'layers_clear' : 'layers'}</span>
          </button>
          <button className="icon-btn" onClick={toggleFullscreen} title="Fullscreen">
            <span className="material-symbols-rounded">{isFullscreen ? 'fullscreen_exit' : 'fullscreen'}</span>
          </button>
          <button className="icon-btn drawer-toggle" onClick={() => setDrawerOpen(!drawerOpen)}>
            <span className="material-symbols-rounded">{drawerOpen ? 'menu_open' : 'menu'}</span>
          </button>
        </div>
      </div>

      <div className="geotag-main">
        {/* Device Panel Drawer */}
        <div className={`device-drawer ${drawerOpen ? 'open' : 'closed'}`}>
          <div className="drawer-header">
            <h3>Device List</h3>
            <div className="search-box">
              <span className="material-symbols-rounded">search</span>
              <input 
                type="text" 
                placeholder="Search device name or ID..." 
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
              />
            </div>
            <div className="filter-tabs">
              <button className={filterStatus === 'all' ? 'active' : ''} onClick={() => setFilterStatus('all')}>All</button>
              <button className={filterStatus === 'online' ? 'active' : ''} onClick={() => setFilterStatus('online')}>Online</button>
              <button className={filterStatus === 'offline' ? 'active' : ''} onClick={() => setFilterStatus('offline')}>Offline</button>
              <button className={filterStatus === 'alert' ? 'active' : ''} onClick={() => setFilterStatus('alert')}>Alerts</button>
            </div>
          </div>
          
          <div className="device-list">
            {filteredDevices.map(dev => {
              const matchedSource = mqttSources.find(src => src.id === dev.mqttSourceId);
              const mqttText = matchedSource ? (matchedSource.topic || matchedSource.broker_url) : 'None';
              return (
                <div 
                  key={dev.id} 
                  className={`device-card ${selectedDevice?.id === dev.id ? 'selected' : ''}`}
                  onClick={() => handleDeviceClick(dev)}
                >
                  <div className="card-header">
                    <div className="title">
                      <span className={`status-dot ${dev.status}`}></span>
                      <span className="name">{dev.name}</span>
                    </div>
                    <span className="status">
                      <span className="material-symbols-rounded" style={{ fontSize: '14px', marginRight: '4px' }}>
                        place
                      </span>
                      Geotag
                    </span>
                  </div>
                  <div className="card-body">
                    <span className="id">{dev.name} • {dev.type}</span>
                    <span className="mqtt-source">MQTT Topic: {mqttText}</span>
                    <span className="time">Last seen: {new Date(dev.lastUpdated).toLocaleTimeString()}</span>
                  </div>
                </div>
              );
            })}
            {filteredDevices.length === 0 && (
              <div className="no-results">No devices found.</div>
            )}
          </div>
        </div>

        {/* Map Area */}
        <div className="map-area">
          <MapContainer 
            center={mapCenter} 
            zoom={mapZoom} 
            style={{ height: '100%', width: '100%', borderRadius: '12px' }}
            zoomControl={false}
          >
            <TileLayer
              attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>'
              url={tileLayerUrl}
            />
            <MapController center={mapCenter} zoom={mapZoom} />

            {/* Devices */}
              {filteredDevices.map(dev => {
                const matchedSource = mqttSources.find(src => src.id === dev.mqttSourceId);
                return (
                  <Marker 
                    key={dev.id} 
                    position={[dev.lat, dev.lng]}
                    icon={createCustomIcon(dev.status)}
                    eventHandlers={{
                      click: () => {
                        setSelectedDevice(dev);
                      }
                    }}
                  >
                    <Popup className={`custom-popup ${theme}`}>
                      <div className="popup-content">
                        <h4>{dev.name}</h4>
                        <div className="popup-meta">
                          <span>ID: {dev.id}</span>
                          <span className={`badge ${dev.status}`}>{dev.status.toUpperCase()}</span>
                        </div>
                        <div className="popup-stats">
                          <div className="stat-item">
                            <span className="material-symbols-rounded">location_on</span>
                            <span>{dev.lat.toFixed(4)}, {dev.lng.toFixed(4)}</span>
                          </div>
                          <div className="stat-item">
                            <span className="material-symbols-rounded">sensors</span>
                            <span>MQTT: {matchedSource ? (matchedSource.topic || matchedSource.broker_url) : 'None'}</span>
                          </div>
                        </div>
                        <button
                          className="btn btn-primary btn-sm mt-2 w-100"
                          style={{
                            borderRadius: '8px',
                            fontSize: '12px',
                            fontWeight: 600,
                            padding: '6px 12px',
                            background: 'var(--accent-color, #6366f1)',
                            border: 'none',
                            color: '#ffffff',
                            cursor: 'pointer'
                          }}
                          onClick={async () => {
                            if (dev.mqttSourceId) {
                              try {
                                // Switch active MQTT source
                                await fetch(`/api/mqtt/active/${dev.mqttSourceId}`, { method: 'PUT' });
                                dispatch(metersApi.util.invalidateTags(['ActiveMqttSource', 'MeterData']));
                                window.dispatchEvent(new CustomEvent('mqtt-source-switched'));
                              } catch (err) {
                                console.error('Failed to switch MQTT source from map', err);
                              }
                            }
                            
                            // Match the geotag to a custom dashboard device in settings
                            const matchingDevice = settings.customDashboardDevices?.find(
                              d => d.mqttSourceId === dev.mqttSourceId || d.name === dev.name
                            );
                            if (matchingDevice) {
                              dispatch(setSelectedDeviceId(matchingDevice.id));
                            } else {
                              // If no custom device config, check if we can select by device name from identifier
                              dispatch(setSelectedDeviceId(dev.name));
                            }
                            
                            // Navigate to dashboard
                            navigate('/');
                          }}
                        >
                          View on Dashboard
                        </button>
                        <div className="popup-footer">
                          Last updated: {new Date(dev.lastUpdated).toLocaleTimeString()}
                        </div>
                      </div>
                    </Popup>
                  </Marker>
                );
              })}
          </MapContainer>
        </div>
      </div>
    </div>
  );
}
