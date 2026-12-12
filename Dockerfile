FROM php:8.2-apache

# Google Cloud Run 用（環境変数 PORT / 既定 8080 で待ち受け）
ENV PORT=8080
RUN sed -i 's/80/${PORT}/g' /etc/apache2/sites-available/000-default.conf /etc/apache2/ports.conf

WORKDIR /var/www/html

# ルート (/) に 3D Backrooms (Liminal Archive) を配置
COPY backrooms/ /var/www/html/

# サブフォルダ (/board-shift/) に BOARD SHIFT を同梱（同一ドメインでセッションCookie問題ゼロ）
COPY config.php index.php /var/www/html/board-shift/
COPY api/ /var/www/html/board-shift/api/
COPY lib/ /var/www/html/board-shift/lib/
COPY css/ /var/www/html/board-shift/css/
COPY js/ /var/www/html/board-shift/js/

# キャッシュ＆探索者ログ用ディレクトリに書き込み権限を付与
RUN mkdir -p /var/www/html/cache /var/www/html/board-shift/cache \
    && chown -R www-data:www-data /var/www/html/cache /var/www/html/board-shift/cache

EXPOSE 8080
CMD ["apache2-foreground"]
