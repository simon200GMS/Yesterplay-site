FROM nginx:alpine
COPY index.html /usr/share/nginx/html/index.html
COPY products.html /usr/share/nginx/html/products.html
COPY policies.html /usr/share/nginx/html/policies.html
COPY shop.js /usr/share/nginx/html/shop.js
COPY Bubble.jpg /usr/share/nginx/html/Bubble.jpg
COPY assets/ /usr/share/nginx/html/assets/
EXPOSE 80
