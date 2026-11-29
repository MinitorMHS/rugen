import indexHtml from "./assets/index.html";
import sunlogo from "./assets/lionsun.txt";
import moonlogo from "./assets/hammer.txt";
import darkModeAudio from "./assets/audio.txt";
import howToUseHtml from "./assets/how-to-use.html";
import donateHtml from "./assets/donate.html";

const RISEUP_PROVIDER_URL = "https://black.riseup.net/provider.json";
const RISEUP_SERVICE_URL = "https://api.black.riseup.net/3/config/eip-service.json";
const TURNSTILE_ENABLED = true;

const DEFAULT_OPENVPN_CONFIGURATION = Object.freeze({
  auth: "SHA512",
  cipher: "AES-256-GCM",
  "data-ciphers": "AES-256-GCM",
  dev: "tun",
  float: "",
  keepalive: "10 30",
  "key-direction": "1",
  nobind: true,
  "persist-key": true,
  rcvbuf: "0",
  sndbuf: "0",
  "tls-cipher": "TLS-ECDHE-ECDSA-WITH-AES-256-GCM-SHA384",
  "tls-version-min": "1.2",
  verb: "3",
});

const OPENVPN_CONFIGURATION_OPTIONS = Object.keys(DEFAULT_OPENVPN_CONFIGURATION);


function generateRandomTag() {
  return Math.random().toString(36).substring(2, 7);
}

function generateFilename(locations, gatewaysJson) {
  const randomTag = generateRandomTag();
  const prefix = 'riseup';
  let locationPart = 'all';

  if (locations && locations.length > 0 && !locations.includes('All')) {
    const locationMap = gatewaysJson.locations;
    const countryCodes = new Set();

    locations.forEach(locationName => {
      if (locationMap[locationName] && locationMap[locationName].country_code) {
        countryCodes.add(locationMap[locationName].country_code);
      }
    });

    if (countryCodes.size > 0) {
      locationPart = [...countryCodes].sort().join('-');
    }
  }

  return `${prefix}_${locationPart}_${randomTag}.ovpn`;
}


export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET") {
        switch (url.pathname) {
            case "/":
                let renderedHtml = indexHtml;
                const siteKey = /^[A-Za-z0-9_-]+$/.test(env.TURNSTILE_SITE_KEY || "")
                    ? env.TURNSTILE_SITE_KEY
                    : "1x00000000000000000000AA";
                renderedHtml = renderedHtml.replace(
                    '${turnstileScript}',
                    TURNSTILE_ENABLED
                        ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>'
                        : ''
                );
                renderedHtml = renderedHtml.replace(
                    '${turnstileWidget}',
                    TURNSTILE_ENABLED
                        ? `<div class="flex justify-center"><div class="cf-turnstile" data-sitekey="${siteKey}" data-theme="auto"></div></div>`
                        : ''
                );
                renderedHtml = renderedHtml.replace('${turnstileEnabled}', String(TURNSTILE_ENABLED));
                renderedHtml = renderedHtml.replace('${sunlogo}', sunlogo);
                renderedHtml = renderedHtml.replace('${moonlogo}', moonlogo);
                renderedHtml = renderedHtml.replace('${darkModeAudio}', darkModeAudio);
                return new Response(renderedHtml, { headers: { "Content-Type": "text/html;charset=UTF-8" } });

            case "/how-to-use":
                return new Response(howToUseHtml, { headers: { "Content-Type": "text/html;charset=UTF-8" } });

            case "/donate":
                return new Response(donateHtml, { headers: { "Content-Type": "text/html;charset=UTF-8" } });

            case "/locations":
                try {
                    const gatewaysJson = await fetchRiseupService();
                    
                    const locationMap = gatewaysJson.locations;
                    const uniqueLocations = [...new Set(gatewaysJson.gateways.map(g => g.location))].sort();

                    const locationsWithFlags = uniqueLocations.map(locationName => {
                        return {
                            name: locationName,
                            code: locationMap[locationName]?.country_code || null
                        };
                    });

                    return new Response(JSON.stringify(locationsWithFlags), { headers: { "Content-Type": "application/json" } });
                } catch (error) {
                    return new Response("Could not retrieve locations.", { status: 500 });
                }
        }
    }

    if (request.method === "POST" && url.pathname === "/generate") {
      const formData = await request.formData();

      if (TURNSTILE_ENABLED) {
        const token = formData.get("cf-turnstile-response");
        if (!token) {
          return new Response("CAPTCHA response missing.", { status: 400 });
        }
        if (!env.TURNSTILE_SECRET_KEY) {
          return new Response("Turnstile is not configured.", { status: 500 });
        }

        const turnstileFormData = new FormData();
        turnstileFormData.append("secret", env.TURNSTILE_SECRET_KEY);
        turnstileFormData.append("response", token);
        turnstileFormData.append("remoteip", request.headers.get("CF-Connecting-IP") || "");

        const turnstileResult = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
          body: turnstileFormData,
          method: "POST",
        });
        const outcome = await turnstileResult.json();
        if (!outcome.success) {
          return new Response("CAPTCHA verification failed.", { status: 403 });
        }
      }

      try {
        const gatewaysJson = await fetchRiseupService();

        const noIpv6 = formData.get("no-ipv6") === "on";
        const noDnsLeak = formData.get("no-dns-leak") === "on";
        const requestedProtocol = formData.get("protocol");
        const protocol = requestedProtocol === "udp" ? "udp" : "tcp";
        const locations = formData.getAll("locations");

        const filename = generateFilename(locations, gatewaysJson);
        const ovpnConfig = await generateOvpnConfig(noIpv6, noDnsLeak, protocol, locations, gatewaysJson);

        return new Response(ovpnConfig, {
          headers: {
            "Content-Type": "application/x-openvpn-profile",
            "Content-Disposition": `attachment; filename="${filename}"`,
          },
        });
      } catch (error) {
        console.error("Failed to generate OpenVPN config:", error);
        return new Response(`Error generating config: ${error.message}`, { status: 500 });
      }
    }

    return new Response("Not Found", { status: 404 });
  },
};

async function fetchRiseupService() {
  const response = await fetch(RISEUP_SERVICE_URL, {
    headers: { Accept: "application/json", "Cache-Control": "no-cache" },
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch Riseup service metadata: ${response.statusText}`);
  }
  return response.json();
}

async function generateOvpnConfig(noIpv6, noDnsLeak, protocol, locations, gatewaysJson) {
  const [keyCertResponse, caCert] = await Promise.all([
    fetch("https://api.black.riseup.net/3/cert", { headers: { Accept: "text/plain" } }),
    fetchLatestCaCertificate(),
  ]);
  if (!keyCertResponse.ok) throw new Error(`Failed to fetch certificate: ${keyCertResponse.statusText}`);
  const keyCertText = await keyCertResponse.text();
  let config = getBaseConfig(protocol, caCert, gatewaysJson.openvpn_configuration);
  const remoteLines = generateRemoteList(gatewaysJson, locations, protocol);
  if (!remoteLines) throw new Error("Could not generate server list from API response.");
  config = config.replace("# Riseup available servers will be inserted here", remoteLines);
  if (noIpv6) config += getNoIpv6Block();
  if (noDnsLeak) config += getNoDnsLeakBlock();
  const keyMatch = keyCertText.match(/-----BEGIN RSA PRIVATE KEY-----(.|\n|\r)*?-----END RSA PRIVATE KEY-----/);
  const certMatch = keyCertText.match(/-----BEGIN CERTIFICATE-----(.|\n|\r)*?-----END CERTIFICATE-----/);
  if (!keyMatch || !certMatch) throw new Error("Could not parse key/certificate from Riseup API response.");
  
  config += `\n<key>\n${keyMatch[0]}\n</key>\n`;
  config += `\n<cert>\n${certMatch[0]}\n</cert>\n`;
  
  return config;
}

async function fetchLatestCaCertificate() {
  const noCacheHeaders = {
    Accept: "application/json",
    "Cache-Control": "no-cache",
  };
  const providerResponse = await fetch(RISEUP_PROVIDER_URL, { headers: noCacheHeaders });
  if (!providerResponse.ok) {
    throw new Error(`Failed to fetch Riseup provider metadata: ${providerResponse.statusText}`);
  }

  const provider = await providerResponse.json();
  const caUrl = new URL(provider.ca_cert_uri);
  if (caUrl.protocol !== "https:" || (caUrl.hostname !== "riseup.net" && !caUrl.hostname.endsWith(".riseup.net"))) {
    throw new Error("Riseup provider metadata returned an invalid CA certificate URL.");
  }

  const caResponse = await fetch(caUrl.toString(), {
    headers: { Accept: "application/x-pem-file", "Cache-Control": "no-cache" },
  });
  if (!caResponse.ok) {
    throw new Error(`Failed to fetch Riseup CA certificate: ${caResponse.statusText}`);
  }

  const caText = await caResponse.text();
  const caMatch = caText.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/);
  if (!caMatch) throw new Error("Could not parse the Riseup CA certificate.");

  await verifyCertificateFingerprint(caMatch[0], provider.ca_cert_fingerprint);
  return caMatch[0];
}

async function verifyCertificateFingerprint(pem, advertisedFingerprint) {
  const expected = String(advertisedFingerprint || "")
    .replace(/^SHA256:\s*/i, "")
    .replace(/:/g, "")
    .toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(expected)) {
    throw new Error("Riseup provider metadata returned an invalid CA certificate fingerprint.");
  }

  const base64 = pem
    .replace(/-----BEGIN CERTIFICATE-----|-----END CERTIFICATE-----/g, "")
    .replace(/\s/g, "");
  const binary = atob(base64);
  const der = Uint8Array.from(binary, character => character.charCodeAt(0));
  const digest = await crypto.subtle.digest("SHA-256", der);
  const actual = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");

  if (actual !== expected) {
    throw new Error("Riseup CA certificate fingerprint verification failed.");
  }
}

function generateRemoteList(gatewaysJson, locations, protocol) {
  let remoteLines = [];
  const useAllLocations = !locations || locations.length === 0 || locations.includes("All");
  const filteredGateways = useAllLocations 
    ? gatewaysJson.gateways 
    : gatewaysJson.gateways.filter(g => locations.includes(g.location));
  if (filteredGateways && Array.isArray(filteredGateways)) {
    filteredGateways.forEach((gateway) => {
      const ip = gateway.ip_address;
      const openvpnTransports = gateway.capabilities?.transport?.filter((transport) =>
        transport.type === "openvpn" &&
        Array.isArray(transport.ports) &&
        (!Array.isArray(transport.protocols) || transport.protocols.includes(protocol))
      ) || [];

      openvpnTransports.forEach((transport) => {
        transport.ports.forEach((port) => {
          const portNumber = Number(port);
          if (isSafeOpenvpnToken(ip) && Number.isInteger(portNumber) && portNumber >= 1 && portNumber <= 65535) {
            remoteLines.push(`remote ${ip} ${port}`);
          }
        });
      });
    });
  }
  return [...new Set(remoteLines)].join("\n");
}

function getOpenvpnConfiguration(openvpnConfiguration) {
  const hasProviderConfiguration = openvpnConfiguration &&
    typeof openvpnConfiguration === "object" &&
    !Array.isArray(openvpnConfiguration) &&
    Object.keys(openvpnConfiguration).length > 0;
  const configuration = hasProviderConfiguration
    ? openvpnConfiguration
    : DEFAULT_OPENVPN_CONFIGURATION;

  return OPENVPN_CONFIGURATION_OPTIONS.flatMap((option) => {
    const value = configuration[option];
    if (value === undefined || value === false || value === null) return [];
    if (value === true || value === "") return [option];
    if (!isSafeOpenvpnValue(value)) {
      throw new Error(`Riseup returned an invalid OpenVPN value for ${option}.`);
    }
    return [`${option} ${value}`];
  }).join("\n");
}

function isSafeOpenvpnToken(value) {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:+-]*$/.test(value);
}

function isSafeOpenvpnValue(value) {
  return (typeof value === "string" || typeof value === "number") &&
    /^[A-Za-z0-9][A-Za-z0-9_.:+,@/!=-]*(?: [A-Za-z0-9][A-Za-z0-9_.:+,@/!=-]*)*$/.test(String(value));
}

function getBaseConfig(protocol = "tcp", caCert, openvpnConfiguration) {
  const providerDirectives = getOpenvpnConfiguration(openvpnConfiguration);
  return `client
${providerDirectives}
proto ${protocol}
# Riseup available servers will be inserted here
remote-random
persist-tun
pull-filter ignore "ping"
pull-filter ignore "ping-restart"
server-poll-timeout 10
connect-retry 1 2
connect-retry-max 1
remote-cert-tls server
<ca>
${caCert}
</ca>`;
}

function getNoIpv6Block() {
  return `
# Disable IPv6
pull-filter ignore "tun-ipv6"
pull-filter ignore "route-ipv6"
pull-filter ignore "ifconfig-ipv6"
pull-filter ignore "redirect-gateway"
block-ipv6
redirect-gateway def1`;
}

function getNoDnsLeakBlock() {
  return `
# Avoid using ISP dns servers
pull-filter ignore "block-outside-dns"
pull-filter ignore "dhcp-option"
dhcp-option DNS 1.1.1.1
script-security 2
up "/usr/bin/env bash -c '/etc/openvpn/update-resolv-conf $* || /etc/openvpn/up.sh $*'"
down "/usr/bin/env bash -c '/etc/openvpn/update-resolv-conf $* || /etc/openvpn/down.sh $*'"`;
}
