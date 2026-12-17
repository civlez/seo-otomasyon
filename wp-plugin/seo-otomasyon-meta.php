<?php
/**
 * Plugin Name: SEO Otomasyon Meta Yardımcısı
 * Description: Yoast / Rank Math title, meta description ve odak anahtar kelime alanlarını REST API üzerinden yazılabilir yapar (SEO Otomasyon uygulaması için).
 * Version: 1.0
 */
if (!defined('ABSPATH')) exit;

add_action('init', function () {
    $keys = [
        '_yoast_wpseo_title', '_yoast_wpseo_metadesc', '_yoast_wpseo_focuskw',
        'rank_math_title', 'rank_math_description', 'rank_math_focus_keyword',
    ];
    foreach (['post', 'page'] as $type) {
        foreach ($keys as $key) {
            register_post_meta($type, $key, [
                'show_in_rest'  => true,
                'single'        => true,
                'type'          => 'string',
                'auth_callback' => function () { return current_user_can('edit_posts'); },
            ]);
        }
    }
});
