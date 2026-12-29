const hash = location.hash.replace(/^#/, "");
const route = hash.startsWith("/") ? hash : "/dashboard";
location.replace(route);
