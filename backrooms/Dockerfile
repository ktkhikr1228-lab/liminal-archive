FROM php:8.2-apache

# Cloud Run はデフォルトで 8080 番ポート（または環境変数 PORT）を待ち受ける
ENV PORT=8080
RUN sed -i 's/80/${PORT}/g' /etc/apache2/sites-available/000-default.conf /etc/apache2/ports.conf

WORKDIR /var/www/html
COPY . /var/www/html/

# キャッシュ用ディレクトリを作成して Apache ユーザーに書き込み権限を付与
RUN mkdir -p /var/www/html/cache && chown -R www-data:www-data /var/www/html/cache

EXPOSE 8080
CMD ["apache2-foreground"]
